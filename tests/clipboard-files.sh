#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob dotglob

repository=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
worker=$repository/ClipboardFiles.sh
scratch=$(mktemp --directory -- /tmp/clipboard-plus-files-test.XXXXXXXXXX)
worker_pids=()
command_fds=()
event_fds=()
editor_paths=()
editor_directories=()

cleanup() {
  local status=$?
  local fd pid
  trap - EXIT
  # Release every controlled editor before removing any fixture it could use.
  for fd in "${command_fds[@]}"; do
    printf 'succeed\n' >&"$fd" || :
  done
  for pid in "${worker_pids[@]}"; do
    if [[ -n $pid ]]; then wait "$pid" || :; fi
  done
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

expect_success() {
  "$@" > "$scratch/stdout" 2> "$scratch/stderr" || fail "Expected successful file operation: $*"
  cmp -- "$scratch/ok" "$scratch/stdout" || fail 'Success did not produce exactly ok and a newline.'
  [[ ! -s $scratch/stderr ]] || fail 'Unexpected successful-operation diagnostic.'
}

expect_failure() {
  local expected=$1 actual=0
  shift
  "$@" > "$scratch/stdout" 2> "$scratch/stderr" || actual=$?
  (( actual == expected )) || fail "Expected exit $expected, got $actual."
  [[ ! -s $scratch/stdout && -s $scratch/stderr ]] || fail 'Failure must emit only a diagnostic, not success.'
}

expect_only_child() {
  local directory=$1 expected=$2
  local children=("$directory"/*)
  [[ ${#children[@]} == 1 && ${children[0]} == "$expected" ]] || fail "Unexpected leftover or missing file in $directory."
}

expect_original() {
  cmp -- "$source" "$scratch/original" || fail 'The original source image changed.'
}

printf 'ok\n' > "$scratch/ok"
printf 'original image bytes\0\377\n' > "$scratch/original"
source=$scratch/'source ü ;$(not-a-command).png'
cp -- "$scratch/original" "$source"
chmod 400 -- "$source"
expect_success bash "$worker" check "$source"

mkdir -- "$scratch/fresh"
destination=$scratch/'fresh/saved ü ;$(not-a-command).png'
expect_success bash "$worker" copy "$source" "$destination"
cmp -- "$source" "$destination" || fail 'Saved copy differs from the source bytes.'
[[ ! $source -ef $destination ]] || fail 'Saved copy is a hard link to the original.'
[[ $(stat -c '%a' -- "$destination") == 600 ]] || fail 'Saved copy is not private.'
expect_only_child "$scratch/fresh" "$destination"
expect_original

# Existing names are never replaced or followed, even if they contain identical
# bytes or are dangling symlinks. Each directory must retain only its original name.
printf 'protected destination\n' > "$scratch/protected"
printf 'protected destination\n' > "$scratch/protected-expected"
for kind in regular symlink dangling directory hardlink; do
  directory=$scratch/existing-$kind
  mkdir -- "$directory"
  destination=$directory/destination.png
  case $kind in
    regular) cp -- "$scratch/protected" "$destination" ;;
    symlink) ln -s -- "$scratch/protected" "$destination" ;;
    dangling) ln -s -- "$scratch/absent-target" "$destination" ;;
    directory) mkdir -- "$destination"; cp -- "$scratch/protected" "$destination/keep" ;;
    hardlink) ln -- "$source" "$destination" ;;
  esac
  expect_failure 1 bash "$worker" copy "$source" "$destination"
  expect_only_child "$directory" "$destination"
  case $kind in
    regular) cmp -- "$scratch/protected-expected" "$destination" ;;
    symlink) [[ -L $destination && $destination -ef $scratch/protected ]] ;;
    dangling) [[ -L $destination && ! -e $destination ]] ;;
    directory) expect_only_child "$destination" "$destination/keep"; cmp -- "$scratch/protected-expected" "$destination/keep" ;;
    hardlink) [[ $destination -ef $source ]] ;;
  esac || fail "Existing $kind destination was changed."
  expect_original
  cmp -- "$scratch/protected-expected" "$scratch/protected" || fail 'A symlink target was modified.'
done
[[ ! -e $scratch/absent-target ]] || fail 'A dangling symlink target was created.'

# Publication happens inside the copy helper through a held descriptor, so no
# staging pathname or ln invocation exists for the shell to intercept. The atomic
# refusal of a destination created after the preflight, short writes, and a failed
# transfer are covered against the helper itself in tests/clipboard-copy.py.

# A source larger than one transfer chunk must arrive byte-complete.
mkdir -- "$scratch/large"
head -c 3145729 /dev/urandom > "$scratch/large-source.png"
expect_success bash "$worker" copy "$scratch/large-source.png" "$scratch/large/destination.png"
cmp -- "$scratch/large-source.png" "$scratch/large/destination.png" || fail 'A multi-chunk copy did not reproduce the source bytes.'
expect_only_child "$scratch/large" "$scratch/large/destination.png"

# A destination directory that cannot be written must fail visibly, without a
# fallback location, a partial file, or staging leftovers.
mkdir -- "$scratch/unwritable"
chmod 500 -- "$scratch/unwritable"
expect_failure 1 bash "$worker" copy "$source" "$scratch/unwritable/destination.png"
unwritable_children=("$scratch/unwritable"/*)
(( ${#unwritable_children[@]} == 0 )) || fail 'A refused destination directory gained a file.'
chmod 700 -- "$scratch/unwritable"
expect_original

# The worker must find its copy helper next to itself, however it was invoked.
mkdir -- "$scratch/relative"
repository_parent=$(dirname -- "$repository")
repository_name=$(basename -- "$repository")
cd -- "$repository"
expect_success bash ./ClipboardFiles.sh copy "$source" "$scratch/relative/dot-slash.png"
expect_success bash ClipboardFiles.sh copy "$source" "$scratch/relative/bare-name.png"
cd -- "$repository_parent"
expect_success bash "$repository_name/ClipboardFiles.sh" copy "$source" "$scratch/relative/nested.png"
cd -- "$repository"
for invocation in dot-slash bare-name nested; do
  cmp -- "$source" "$scratch/relative/$invocation.png" || fail "A $invocation worker invocation did not save the source bytes."
done
expect_original

# Invalid paths and non-directory parents must fail without allocating output.
expect_failure 1 bash "$worker" copy "$source" "$scratch/missing-parent/copy.png"
[[ ! -e $scratch/missing-parent ]] || fail 'A missing destination parent was created.'
expect_failure 1 bash "$worker" copy "$source" "$source/copy.png"
expect_failure 1 bash "$worker" check "$scratch"
expect_failure 1 bash "$worker" check "$source" extra
expect_failure 1 bash "$worker" copy "$source"
expect_failure 1 bash "$worker" check relative.png
newline_source=$scratch/$'line\nbreak.png'
cp -- "$source" "$newline_source"
expect_failure 1 bash "$worker" check "$newline_source"
expect_failure 1 bash "$worker" copy "$source" "$scratch/"$'line\rbreak.png'
printf -v long_path '/%4096s' ''
expect_failure 1 bash "$worker" check "$long_path"
expect_original

# Pinned images: content-named private copies in a fixed directory under HOME.
pin_home=$scratch/pin-home
pin_data=$pin_home/.local/share/io.github.idr4n.clipboard-plus
pin_directory=$pin_data/images
mkdir -p -- "$pin_home"
pin_digest=$(sha256sum -- "$source")
pin_digest=${pin_digest%% *}
pinned=$pin_directory/$pin_digest.png
expect_success env -u HOME bash "$worker" check "$source"
expect_failure 3 env -u HOME bash "$worker" check "/.local/share/io.github.idr4n.clipboard-plus/images/$pin_digest.png"
expect_failure 3 env HOME= bash "$worker" check "/.local/share/io.github.idr4n.clipboard-plus/images/$pin_digest.png"

expect_pinned() {
  local expected=$1 disposition=$2
  shift 2
  HOME=$pin_home "$@" > "$scratch/stdout" 2> "$scratch/stderr" || fail "Expected pinned image: $*"
  printf '%s\n%s\nok\n' "$disposition" "$expected" | cmp -- - "$scratch/stdout" || fail 'Incorrect image publication report.'
  [[ ! -s $scratch/stderr ]] || fail 'Unexpected pinning diagnostic.'
}

expect_pinned "$pinned" created bash "$worker" pin-image "$source" png
cmp -- "$source" "$pinned" || fail 'Pinned image differs from the source bytes.'
[[ ! $source -ef $pinned ]] || fail 'Pinned image is a hard link to the original.'
[[ $(stat -c '%a' -- "$pinned") == 600 ]] || fail 'Pinned image is not private.'
[[ $(stat -c '%a' -- "$pin_directory") == 700 ]] || fail 'Pinned-image directory is not private.'
expect_only_child "$pin_directory" "$pinned"
expect_original
# Pinning identical bytes again reuses the same file.
expect_pinned "$pinned" reused bash "$worker" pin-image "$source" png
expect_only_child "$pin_directory" "$pinned"
# An existing directory is made private again.
chmod 755 -- "$pin_directory"
expect_pinned "$pinned" reused bash "$worker" pin-image "$source" png
[[ $(stat -c '%a' -- "$pin_directory") == 700 ]] || fail 'Pinned-image directory permissions were not restored.'

# A different file, symlink, or directory under the content name is never replaced.
printf 'second image\n' > "$scratch/second.webp"
second_digest=$(sha256sum -- "$scratch/second.webp")
second_pinned=$pin_directory/${second_digest%% *}.webp
for kind in regular symlink directory; do
  case $kind in
    regular) printf 'different bytes\n' > "$second_pinned" ;;
    symlink) ln -s -- "$scratch/protected" "$second_pinned" ;;
    directory) mkdir -- "$second_pinned" ;;
  esac
  expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image "$scratch/second.webp" webp
  case $kind in
    regular) [[ $(< "$second_pinned") == 'different bytes' ]] ;;
    symlink) [[ -L $second_pinned && $second_pinned -ef $scratch/protected ]] ;;
    directory) [[ -d $second_pinned && ! -L $second_pinned ]] ;;
  esac || fail "An existing $kind pinned name was changed."
  pin_children=("$pin_directory"/*)
  (( ${#pin_children[@]} == 2 )) || fail 'A refused pin left a staging file.'
  rm -rf -- "$second_pinned"
done
cmp -- "$scratch/protected-expected" "$scratch/protected" || fail 'A pinned-name symlink target was modified.'
expect_pinned "$second_pinned" created bash "$worker" pin-image "$scratch/second.webp" webp
# Identical bytes are reused only from this user's private, singly linked copy.
chmod 644 -- "$second_pinned"
expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image "$scratch/second.webp" webp
[[ $(stat -c '%a' -- "$second_pinned") == 644 ]] || fail 'A refused reuse changed the existing file.'
chmod 600 -- "$second_pinned"
ln -- "$second_pinned" "$scratch/second-hard-link"
expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image "$scratch/second.webp" webp
rm -f -- "$scratch/second-hard-link"
expect_pinned "$second_pinned" reused bash "$worker" pin-image "$scratch/second.webp" webp
# The helper itself refuses a fifo or other non-regular source without blocking.
mkfifo -- "$scratch/fifo.png"
expect_failure 1 timeout 10 /usr/bin/python3 -I -S -B "$repository/ClipboardPins.py" pin "$pin_directory" "$scratch/fifo.png" png
expect_failure 1 /usr/bin/python3 -I -S -B "$repository/ClipboardPins.py" pin "$pin_directory" "$scratch" png
expect_failure 1 /usr/bin/python3 -I -S -B "$repository/ClipboardPins.py" pin "$pin_directory" "$source" exe
expect_failure 1 /usr/bin/python3 -I -S -B "$repository/ClipboardPins.py" unpin "$pin_directory" "$source"
expect_failure 1 /usr/bin/python3 -I -S -B "$repository/ClipboardPins.py" pin relative "$source" png
pin_children=("$pin_directory"/*)
(( ${#pin_children[@]} == 2 )) || fail 'A refused helper call changed the pinned-image directory.'

expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image "$source" 'png/../../outside'
expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image relative.png png
expect_failure 1 env HOME="$pin_home" bash "$worker" pin-image "$scratch" png
expect_failure 1 env HOME=relative bash "$worker" pin-image "$source" png
link_data=$scratch/link-home/.local/share/io.github.idr4n.clipboard-plus
mkdir -p -- "${link_data%/*}" "$scratch/elsewhere"
ln -s -- "$scratch/elsewhere" "$link_data"
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" pin-image "$source" png
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" read-pins
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" write-pins absent < /dev/null
rm -- "$link_data"
mkdir -- "$link_data"
ln -s -- "$scratch/elsewhere" "$link_data/images"
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" migrate-image "$pin_digest.png"
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" pin-image "$source" png
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" read-pins
elsewhere_children=("$scratch/elsewhere"/*)
(( ${#elsewhere_children[@]} == 0 )) || fail 'A symlinked directory was followed.'

# Unpinning removes only content-named regular files directly inside that directory.
for outside in "$source" "$pin_directory/../images/$pin_digest.png" "$pin_directory/./$pin_digest.png" \
    "$pin_directory/notes.png" "$pin_directory/$pin_digest.exe" "$pin_directory" "$pin_directory/" relative.png; do
  expect_failure 1 env HOME="$pin_home" bash "$worker" unpin-image "$outside" absent
done
expect_original
[[ -f $pinned ]] || fail 'A refused unpin removed the pinned image.'
expect_failure 1 env HOME="$scratch/elsewhere-home" bash "$worker" unpin-image "$pinned" absent
[[ -f $pinned ]] || fail 'Unpinning trusted another HOME.'
expect_failure 4 env HOME="$pin_home" bash "$worker" unpin-image "$pinned" 1:2:3:4
[[ -f $pinned ]] || fail 'A stale release removed the image.'
HOME=$pin_home expect_success bash "$worker" unpin-image "$pinned" absent
[[ ! -e $pinned ]] || fail 'Unpinning did not remove the pinned image.'
HOME=$pin_home expect_success bash "$worker" unpin-image "$pinned" absent
ln -s -- "$scratch/protected" "$pinned"
expect_failure 1 env HOME="$pin_home" bash "$worker" unpin-image "$pinned" absent
[[ -L $pinned ]] || fail 'Unpinning removed a symlink.'
rm -f -- "$pinned"
mkdir -- "$pinned"
expect_failure 1 env HOME="$pin_home" bash "$worker" unpin-image "$pinned" absent
[[ -d $pinned ]] || fail 'Unpinning removed a directory.'
rmdir -- "$pinned"
expect_failure 1 env HOME="$scratch/link-home" bash "$worker" unpin-image \
  "$link_data/images/$pin_digest.png" absent

# The pins file: bounded reads, and complete, private, atomic replacement.
pins_file=$pin_data/saved-items.json
fingerprint() {
  /usr/bin/python3 -I -c 'import os,sys; s=os.stat(sys.argv[1]); print(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,sep=":")' "$1"
}
read_status=0
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout" 2> "$scratch/stderr" || read_status=$?
(( read_status == 3 )) && [[ $(< "$scratch/stdout") == 'absent 0' && ! -s $scratch/stderr ]] || fail 'Missing store status is wrong.'
: > "$pins_file"
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout" || fail 'Reading an empty pins file failed.'
[[ $(< "$scratch/stdout") == "$(fingerprint "$pins_file") 0" ]] || fail 'Wrong empty store header.'
rm -f -- "$pins_file"

expected=absent
write_store() {
  HOME=$pin_home bash "$worker" write-pins "$expected" > "$scratch/stdout" || fail 'Guarded write failed.'
  expected=$(fingerprint "$pins_file")
  printf '%s\nok\n' "$expected" | cmp -- - "$scratch/stdout" || fail 'Wrong published fingerprint.'
}
printf '{"version":2,"items":[{"id":"i1","entry":{"type":"text","text":"first"},"savedAt":"t"}],"pinned":["i1"],"lists":[]}\n' > "$scratch/pins-first.json"
write_store < "$scratch/pins-first.json"
cmp -- "$scratch/pins-first.json" "$pins_file" || fail 'Written pins differ from the input.'
[[ $(stat -c '%a' -- "$pins_file") == 600 ]] || fail 'The pins file is not private.'
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout" 2> "$scratch/stderr" || fail 'Reading pins failed.'
[[ ! -s $scratch/stderr ]] || fail 'Unexpected pins read diagnostic.'
[[ $(head -n 1 "$scratch/stdout") == "$expected 0" ]] || fail 'Wrong read fingerprint.'
tail -n +2 "$scratch/stdout" | cmp -- "$scratch/pins-first.json" - || fail 'Read pins differ from the file.'
[[ $(stat -c '%a' -- "$pin_data") == 700 ]] || fail 'The data directory is not private.'
for mode in 644 400 000; do
  chmod "$mode" "$pins_file"
  HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout"
  [[ $(stat -c '%a' "$pins_file") == 600 ]] || fail 'Store read did not restore mode 600.'
done
ln "$pins_file" "$scratch/linked-store"
chmod 644 "$pins_file"
expect_failure 1 env HOME="$pin_home" bash "$worker" read-pins
[[ $(< "$scratch/stderr") == *'singly linked'* && $(stat -c '%a' "$scratch/linked-store") == 644 ]] || fail 'Hard-linked store was not safely refused.'
rm "$scratch/linked-store"
chmod 000 "$pins_file"
expect_failure 1 env HOME="$pin_home" bash "$worker" write-pins "$expected" < "$scratch/pins-first.json"
chmod 600 "$pins_file"
expect_failure 4 env HOME="$pin_home" bash "$worker" write-pins absent < "$scratch/pins-first.json"
expect_failure 4 env HOME="$pin_home" bash "$worker" write-pins "1:2:3:4" < "$scratch/pins-first.json"
[[ $(fingerprint "$pins_file") == "$expected" ]] || fail 'Mismatch changed the saved file.'
mv -- "$pins_file" "$pins_file.away"
expect_failure 4 env HOME="$pin_home" bash "$worker" write-pins "$expected" < "$scratch/pins-first.json"
[[ ! -e $pins_file ]] || fail 'Missing store was recreated after a mismatch.'
mv -- "$pins_file.away" "$pins_file"
pin_state_children() {
  local children=("$pin_data"/.saved-items.json.*)
  (( ${#children[@]} == 0 )) || fail 'A pins write left a staging file.'
}
pin_state_children
head -c 4194304 /dev/zero | tr '\0' ' ' > "$scratch/pins-limit.json"
printf '{"version":2,"items":[],"pinned":[],"lists":[]}' | dd of="$scratch/pins-limit.json" conv=notrunc status=none
write_store < "$scratch/pins-limit.json"
cmp -- "$scratch/pins-limit.json" "$pins_file" || fail 'A pins file at the size limit was not written.'
write_store < "$scratch/pins-first.json"
# Truncated, v1, wrong-version, incomplete-shape, empty, and oversized input never replaces the file.
printf '{"version":2,"items":[{"id":"cut' > "$scratch/pins-truncated.json"
printf '[]' > "$scratch/pins-array.json"
printf '{"version":1,"pins":[{"entry":{"type":"text","text":"v1"},"pinnedAt":"t"}]}\n' > "$scratch/pins-v1.json"
printf '{"version":3,"items":[],"pinned":[],"lists":[]}\n' > "$scratch/pins-version.json"
printf '{"version":2,"pinned":[],"lists":[]}\n' > "$scratch/pins-no-items.json"
printf '{"version":2,"items":[],"lists":[]}\n' > "$scratch/pins-no-pinned.json"
printf '{"version":2,"items":[],"pinned":[]}\n' > "$scratch/pins-no-lists.json"
printf '{"version":2,"items":{},"pinned":[],"lists":[]}\n' > "$scratch/pins-bad-items.json"
printf '{"version":2,"items":[],"pinned":{},"lists":[]}\n' > "$scratch/pins-bad-pinned.json"
printf '{"version":2,"items":[],"pinned":[],"lists":{}}\n' > "$scratch/pins-bad-lists.json"
: > "$scratch/pins-empty.json"
{ cat -- "$scratch/pins-limit.json"; printf ' '; } > "$scratch/pins-oversized.json"
for input in truncated array v1 version no-items no-pinned no-lists bad-items bad-pinned bad-lists empty oversized; do
  expect_failure 1 env HOME="$pin_home" bash "$worker" write-pins "$expected" < "$scratch/pins-$input.json"
  cmp -- "$scratch/pins-first.json" "$pins_file" || fail "A $input pins write replaced the file."
  pin_state_children
done
HOME=$pin_home bash "$worker" read-pins < /dev/null > "$scratch/stdout" || fail 'Reading pins failed.'
cp -- "$scratch/pins-oversized.json" "$pins_file"
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout" || fail 'Reading oversized pins failed.'
[[ $(tail -n +2 "$scratch/stdout" | wc -c) == 4194305 ]] || fail 'Pins reads are not bounded to the limit plus one byte.'
rm -f -- "$pins_file"
mkdir -- "$pins_file"
expect_failure 1 env HOME="$pin_home" bash "$worker" read-pins
expect_failure 4 env HOME="$pin_home" bash "$worker" write-pins "$expected" < "$scratch/pins-first.json"
[[ -d $pins_file ]] || fail 'A pins write replaced a directory.'
pin_state_children
expect_failure 1 env HOME=relative bash "$worker" write-pins absent < "$scratch/pins-first.json"
expect_failure 1 env HOME="$pin_home" bash "$worker" read-pins extra

# Migration is content-verified in both directions and never overwrites a backup.
rmdir -- "$pins_file"
expected=absent
write_store < "$scratch/pins-first.json"
old_state=$pin_home/.local/state/omarchy
old_images=$old_state/clipboard-plus-pins
old_store=$old_state/clipboard-plus-pins.json
install -d -m 700 -- "$old_images"
# The old file is owned by us but has drifted from its original private mode.
install -m 640 -- "$source" "$old_images/$pin_digest.png"
cp -- "$pins_file" "$old_store"
legacy=$(fingerprint "$old_store")
HOME=$pin_home bash "$worker" read-old-pins > "$scratch/stdout"
[[ $(head -n1 "$scratch/stdout") == "$legacy 0" ]] || fail 'Wrong legacy fingerprint.'
tail -n +2 "$scratch/stdout" | cmp -- "$old_store" -
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout"
[[ $(head -n1 "$scratch/stdout") == "$expected 1" ]] || fail 'Legacy file was not reported.'
migrate=(env HOME="$pin_home" bash "$worker" migrate-image)
retire=(env HOME="$pin_home" bash "$worker" retire-old-store)
expect_failure 1 "${migrate[@]}" "../$pin_digest.png"
expect_success "${migrate[@]}" "$pin_digest.gif"
printf 'wrong bytes' > "$pin_directory/$pin_digest.gif"
expect_failure 1 "${migrate[@]}" "$pin_digest.gif"
mv "$old_images" "$old_images.away"
expect_failure 1 "${migrate[@]}" "$pin_digest.gif"
mv "$old_images.away" "$old_images"
rm "$pin_directory/$pin_digest.gif"
ln -s -- "$source" "$old_images/$pin_digest.gif"
expect_failure 1 "${migrate[@]}" "$pin_digest.gif"
rm -- "$old_images/$pin_digest.gif"
printf 'bad source' > "$old_images/$pin_digest.gif"
expect_failure 1 "${migrate[@]}" "$pin_digest.gif"
[[ ! -e $pin_directory/$pin_digest.gif ]] || fail 'Wrong source bytes were published.'
printf 'different destination' > "$pinned"
expect_failure 1 "${migrate[@]}" "$pin_digest.png"
[[ $(< "$pinned") == 'different destination' ]] || fail 'Image migration replaced different bytes.'
rm -- "$pinned"
expect_success "${migrate[@]}" "$pin_digest.png"
cmp -- "$pinned" "$source"
expect_success "${migrate[@]}" "$pin_digest.png"
printf 'backup sentinel' > "$old_store.migrated"
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout"
[[ $(head -n1 "$scratch/stdout") == "$expected 3" ]] || fail 'Backup collision did not get its own state.'
expect_failure 1 "${retire[@]}" "$legacy" "$expected"
[[ $(< "$old_store.migrated") == 'backup sentinel' && -f $old_images/$pin_digest.png ]] || fail 'Existing backup or old image was changed.'
rm -- "$old_store.migrated"
expect_failure 4 "${retire[@]}" "$legacy" '1:2:3:4'
expect_failure 4 "${retire[@]}" '1:2:3:4' "$expected"
cp -- "$pinned" "$pin_directory/$pin_digest.gif"
install -m 600 -- "$source" "$old_images/$pin_digest.jpg"
printf 'different' > "$pin_directory/$pin_digest.jpg"
# Instrument the real publication syscalls in an isolated worker so TERM can
# target the worker PID at a reproducible point in each migration operation.
mkdir "$scratch/interrupt-worker"
ln -s "$worker" "$scratch/interrupt-worker/ClipboardFiles.sh"
cat > "$scratch/interrupt-worker/ClipboardStore.py" <<'PYTHON'
import os
import signal
import sys

sys.path.insert(0, os.environ["TEST_PLUGIN_DIR"])
import ClipboardStore as store

operation = sys.argv[1]
if operation in ("migrate-image", "pin-image", "restore-images"):
    owner, method = store.images.os, "link"
elif operation == "remove-conflict":
    owner, method = store.images.os, "unlink"
else:
    owner, method = store, "rename_no_replace"
publish = getattr(owner, method)

def interrupt_at_publication(*args, **kwargs):
    if os.environ["TEST_INTERRUPT"] == "before":
        os.kill(os.getpgrp(), signal.SIGTERM)  # worker PID, not the group
    result = publish(*args, **kwargs)
    if os.environ["TEST_INTERRUPT"] == "after":
        os.kill(os.getpgrp(), signal.SIGTERM)
    return result

setattr(owner, method, interrupt_at_publication)
sys.exit(store.main(operation, sys.argv[2:]))
PYTHON
interrupt_worker() {
  local when=$1 status=0
  shift
  env HOME="$pin_home" TEST_PLUGIN_DIR="$repository" TEST_INTERRUPT="$when" \
    bash "$scratch/interrupt-worker/ClipboardFiles.sh" "$@" <&0 > "$scratch/stdout" 2> "$scratch/stderr" &
  wait "$!" 2>> "$scratch/stderr" || status=$?
  (( status == 143 )) || fail "Expected TERM to stop $1, got $status."
}
install -m 600 -- "$source" "$old_images/$pin_digest.jpeg"
interrupt_worker before migrate-image "$pin_digest.jpeg"
[[ ! -e $pin_directory/$pin_digest.jpeg ]] || fail 'Cancelled migration published an image.'
rm "$old_images/$pin_digest.jpeg"
interrupt_worker before retire-old-store "$legacy" "$expected"
[[ -f $old_store && ! -e $old_store.migrated ]] || fail 'Cancelled retirement published a backup.'
interrupt_worker after retire-old-store "$legacy" "$expected"
[[ ! -e $old_store && -e $old_store.migrated && -e $old_images/$pin_digest.png ]] || fail 'Retirement did not stop just after rename.'
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout"
[[ $(head -n1 "$scratch/stdout") == "$expected 2" ]] || fail 'Interrupted cleanup was not reported.'
expect_success "${retire[@]}" absent "$expected"
cmp -- "$pins_file" "$old_store.migrated"
[[ ! -e $old_store && ! -e $old_images/$pin_digest.png && -e $old_images/$pin_digest.gif && ! -e $old_images/$pin_digest.jpg ]] || fail 'Retirement did not preserve unverified copies.'
HOME=$pin_home bash "$worker" read-pins > "$scratch/stdout"
[[ $(head -n1 "$scratch/stdout") == "$expected 0" ]] || fail 'Completed cleanup was requested again.'
rm -- "$old_images/$pin_digest.gif"
[[ $(fingerprint "$old_store.migrated") == "$legacy" ]] || fail 'Cleanup changed the backup.'
mv "$old_store.migrated" "$old_store"
expect_success "${retire[@]}" "$legacy" "$expected"
[[ ! -e $old_images ]] || fail 'Empty old image directory was left behind.'
# Ordinary image publication and release are just as cancellable by a TERM sent to
# the worker PID alone: the helper is exec'd, so it receives the signal itself.
printf 'cancelled pin' > "$scratch/cancel-source.png"
cancel_digest=$(sha256sum < "$scratch/cancel-source.png") && cancel_digest=${cancel_digest%% *}
interrupt_worker before pin-image "$scratch/cancel-source.png" png
[[ ! -e $pin_directory/$cancel_digest.png ]] || fail 'A cancelled pin published its image.'
install -m 600 -- "$scratch/cancel-source.png" "$pin_directory/$cancel_digest.png"
interrupt_worker before unpin-image "$pin_directory/$cancel_digest.png" "$expected"
[[ -f $pin_directory/$cancel_digest.png ]] || fail 'A cancelled unpin removed its image.'
HOME=$pin_home bash "$worker" unpin-image "$pin_directory/$cancel_digest.png" "$expected" > "$scratch/stdout" \
  || fail 'Unpinning the test image failed.'
[[ $(< "$scratch/stdout") == ok && ! -e $pin_directory/$cancel_digest.png ]] || fail 'Unpin did not report ok and remove its image.'
HOME=$pin_home bash "$worker" pin-image "$scratch/cancel-source.png" png > "$scratch/stdout" || fail 'Pinning the test image failed.'
printf 'created\n%s\nok\n' "$pin_directory/$cancel_digest.png" | cmp -- - "$scratch/stdout" || fail 'Wrong pin-image report.'
HOME=$pin_home bash "$worker" unpin-image "$pin_directory/$cancel_digest.png" "$expected" > /dev/null || fail 'Removing the test image failed.'

# Stop only the worker PID at the unlink/link, preserving the conflict and
# keeping the restore target absent, with the sole backup still available.
conflict=saved-items.sync-conflict-20261129-120000-ABC2DEF.json
cp "$pins_file" "$pin_data/$conflict"
interrupt_worker before remove-conflict "$conflict" "$(fingerprint "$pin_data/$conflict")" "$expected"
cmp "$pins_file" "$pin_data/$conflict"
rm "$pin_data/$conflict"
printf '%s\n' "$cancel_digest.png" > "$scratch/restore-request"
interrupt_worker before restore-images < "$scratch/restore-request"
[[ ! -e $pin_directory/$cancel_digest.png ]] || fail 'A cancelled restore published its image.'
cmp "$old_state/clipboard-plus-released/$cancel_digest.png" "$scratch/cancel-source.png"

# A pins job runs as its own process-group leader, and stop-group (the overlay's
# watchdog) ends the whole group, but only while a member carries the job's token.
# Stopped mid-write, the worker and helper clean up their staging file and no child
# survives.
group_members() {
  ps -eo pgid= | awk -v group="$1" '$1 == group' | wc -l
}
# A stopped leader can linger briefly as a zombie until its parent reaps it.
expect_group_gone() {
  local attempt
  for attempt in {1..20}; do
    (( $(group_members "$1") == 0 )) && return 0
    sleep 0.1
  done
  fail "$2"
}
token=0123456789abcdef0123456789abcdef
other_token=fedcba9876543210fedcba9876543210
stop_state=$scratch/stop-home/.local/share/io.github.idr4n.clipboard-plus
mkdir -p -- "$stop_state"
mkfifo -- "$scratch/pins-fifo"
env HOME="$scratch/stop-home" CLIPBOARD_PLUS_JOB_TOKEN="$token" bash "$worker" write-pins absent \
  < "$scratch/pins-fifo" > /dev/null 2>&1 &
writer=$!
exec {pins_feed}> "$scratch/pins-fifo"
printf '{"version": 2, ' >&"$pins_feed"
staging=()
for attempt in {1..50}; do
  staging=("$stop_state"/.saved-items.json.*)
  (( ${#staging[@]} == 1 )) && [[ $(ps -o pgid= -p "$writer" | tr -d ' ') == "$writer" ]] && break
  sleep 0.1
done
(( ${#staging[@]} == 1 )) || fail 'The pins write did not stage its file.'
[[ $(ps -o pgid= -p "$writer" | tr -d ' ') == "$writer" ]] || fail 'A pins job does not lead its own process group.'
members=$(group_members "$writer")
(( members >= 2 )) || fail 'The pins job has no child in its group.'
# A wrong token touches nothing.
bash "$worker" stop-group "$writer" "$other_token" > /dev/null 2> "$scratch/stderr" || fail 'stop-group failed on a wrong token.'
(( $(group_members "$writer") == members )) && kill -0 "$writer" 2> /dev/null || fail 'stop-group signalled a group without its token.'
staging=("$stop_state"/.saved-items.json.*)
(( ${#staging[@]} == 1 )) || fail 'A wrong-token stop-group disturbed the pins write.'
bash "$worker" stop-group "$writer" "$token" > /dev/null 2> "$scratch/stderr" || fail 'stop-group failed on a TERM-able job.'
[[ ! -s $scratch/stderr ]] || fail 'stop-group wrote to stderr on a TERM-able job.'
status=0
wait "$writer" || status=$?
exec {pins_feed}>&-
(( status != 0 )) || fail 'A stopped pins write reported success.'
expect_group_gone "$writer" 'A child of the stopped pins write survived.'
staging=("$stop_state"/.saved-items.json.*)
(( ${#staging[@]} == 0 )) || fail 'A stopped pins write left its staging file.'
[[ ! -e $stop_state/saved-items.json ]] || fail 'A stopped pins write replaced the pins file.'

# A signal sent only to the worker before it receives the payload cancels publication.
env HOME="$scratch/stop-home" bash "$worker" write-pins absent \
  < "$scratch/pins-fifo" > "$scratch/stdout" 2> "$scratch/stderr" &
writer=$!
exec {pins_feed}> "$scratch/pins-fifo"
for attempt in {1..50}; do
  staging=("$stop_state"/.saved-items.json.*)
  (( ${#staging[@]} == 1 )) && break
  sleep 0.1
done
(( ${#staging[@]} == 1 )) || fail 'The PID-only cancellation test did not reach staging.'
kill -TERM "$writer"
cat "$scratch/pins-first.json" >&"$pins_feed"
exec {pins_feed}>&-
if wait "$writer"; then fail 'Worker ignored TERM and reported success.'; fi
staging=("$stop_state"/.saved-items.json.*)
[[ ! -e $stop_state/saved-items.json && ${#staging[@]} == 0 ]] || fail 'Worker-only TERM allowed publication or leaked a stage.'

# A child that ignores TERM is killed with the whole group after the grace period;
# the staging file it strands is swept by the next write once it is stale.
mkdir -- "$scratch/stubborn-bin"
cat > "$scratch/stubborn-bin/jq" <<'STUBBORN'
#!/usr/bin/env bash
trap '' TERM
sleep 30
STUBBORN
chmod 700 -- "$scratch/stubborn-bin/jq"
# Started outside this script's job table, so the expected SIGKILL is not announced;
# stop-group itself waits until the whole group is gone.
writer=$(env HOME="$scratch/stop-home" PATH="$scratch/stubborn-bin:$PATH" CLIPBOARD_PLUS_JOB_TOKEN="$token" bash "$worker" write-pins absent \
  < "$scratch/pins-first.json" > /dev/null 2>&1 & printf '%s' "$!")
for attempt in {1..50}; do
  pgrep -g "$writer" -x sleep > /dev/null && break
  sleep 0.1
done
pgrep -g "$writer" -x sleep > /dev/null || fail 'The stubborn pins write did not start.'
bash "$worker" stop-group "$writer" "$token" > /dev/null 2> "$scratch/stderr" || fail 'stop-group failed on a stubborn job.'
[[ ! -s $scratch/stderr ]] || fail 'stop-group wrote to stderr on a stubborn job.'
expect_group_gone "$writer" 'A TERM-ignoring child survived stop-group.'
staging=("$stop_state"/.saved-items.json.*)
(( ${#staging[@]} == 1 )) || fail 'A killed pins write unexpectedly left no staging file to sweep.'
fresh_staging=$stop_state/.saved-items.json.FRESHFRESH
: > "$fresh_staging"
touch -d '-5 minutes' -- "${staging[0]}"
env HOME="$scratch/stop-home" bash "$worker" write-pins absent < "$scratch/pins-first.json" > "$scratch/stdout" 2> "$scratch/stderr" \
  || fail 'A pins write after a killed one failed.'
[[ ! -e ${staging[0]} ]] || fail 'A stale staging file was not swept.'
[[ -e $fresh_staging ]] || fail 'A fresh staging file (a concurrent writer) was swept.'
cmp -- "$scratch/pins-first.json" "$stop_state/saved-items.json" || fail 'The pins write after a sweep is wrong.'

# A reused process group number: an unrelated group with the same number and no
# token, another token, or the token only inside another variable's value (after
# a newline) is never signalled.
smuggled=$'x\nCLIPBOARD_PLUS_JOB_TOKEN='"$token"$'\ny'
for foreign_env in '' "CLIPBOARD_PLUS_JOB_TOKEN=$other_token" "CLIPBOARD_PLUS_FOREIGN=$smuggled"; do
  foreign=$(env ${foreign_env:+"$foreign_env"} setsid sleep 30 \
    < /dev/null > /dev/null 2>&1 & printf '%s' "$!")
  for attempt in {1..50}; do
    [[ $(ps -o pgid= -p "$foreign" | tr -d ' ') == "$foreign" ]] && break
    sleep 0.1
  done
  [[ $(ps -o pgid= -p "$foreign" | tr -d ' ') == "$foreign" ]] || fail 'The foreign group did not start.'
  bash "$worker" stop-group "$foreign" "$token" > /dev/null 2> "$scratch/stderr" \
    || fail 'stop-group failed on a foreign group.'
  [[ ! -s $scratch/stderr ]] || fail 'stop-group wrote to stderr on a foreign group.'
  sleep 0.3
  kill -0 "$foreign" 2> /dev/null || fail 'stop-group signalled a group that does not carry the token.'
  kill -s KILL -- "-$foreign"
done

expect_failure 1 bash "$worker" stop-group 1 "$token"
expect_failure 1 bash "$worker" stop-group abc "$token"
expect_failure 1 bash "$worker" stop-group 4242 not-a-token
expect_failure 1 bash "$worker" stop-group 4242 "${token}0"
expect_failure 1 bash "$worker" stop-group "$(ps -o pgid= -p $$ | tr -d ' ')" "$token"
expect_failure 1 bash "$worker" stop-group 4242
expect_failure 1 bash "$worker" stop-group

# Pinned text payloads travel on stdin only. Recording boundaries replace the
# clipboard, key injection, browser, and editor; their arguments must be fixed.
mkdir -- "$scratch/payload-bin" "$scratch/payload"
for tool in wl-copy wtype omarchy-launch-browser omarchy-launch-editor uwsm-app; do
  cat > "$scratch/payload-bin/$tool" <<RECORDER
#!/usr/bin/env bash
if [[ \${CLIPBOARD_TEST_FAIL:-} == $tool ]]; then exit 1; fi
printf '%s\n' "\$#" "\$@" > "\$CLIPBOARD_TEST_PAYLOAD/$tool.args"
if [[ $tool == wl-copy ]]; then cat > "\$CLIPBOARD_TEST_PAYLOAD/wl-copy.stdin"; fi
if [[ $tool == omarchy-launch-editor ]]; then cp -- "\$1" "\$CLIPBOARD_TEST_PAYLOAD/editor.text"; fi
RECORDER
  chmod 700 -- "$scratch/payload-bin/$tool"
done
payload_env=(env -u XDG_STATE_HOME PATH="$scratch/payload-bin:$PATH" CLIPBOARD_TEST_PAYLOAD="$scratch/payload" HOME="$pin_home")
printf -- '--copy-only\n$(touch %s)\nsecret token \0042\n' "$scratch/injected" > "$scratch/payload-text"

expect_success "${payload_env[@]}" bash "$worker" paste-text copy < "$scratch/payload-text"
cmp -- "$scratch/payload-text" "$scratch/payload/wl-copy.stdin" || fail 'Copied pinned text differs from the payload.'
[[ $(< "$scratch/payload/wl-copy.args") == 0 ]] || fail 'wl-copy received arguments.'
[[ ! -e $scratch/payload/wtype.args ]] || fail 'Copy-only injected a paste key.'
expect_success "${payload_env[@]}" bash "$worker" paste-text paste < "$scratch/payload-text"
cmp -- "$scratch/payload-text" "$scratch/payload/wl-copy.stdin" || fail 'Pasted pinned text differs from the payload.'
printf '%s\n' 6 -M shift -k Insert -m shift | cmp -- - "$scratch/payload/wtype.args" || fail 'Paste did not inject Shift+Insert like the stock helper.'
[[ ! -e $scratch/injected ]] || fail 'Pinned text was evaluated.'
expect_failure 1 "${payload_env[@]}" bash "$worker" paste-text type < "$scratch/payload-text"
expect_failure 1 "${payload_env[@]}" bash "$worker" paste-text < "$scratch/payload-text"
expect_failure 1 "${payload_env[@]}" CLIPBOARD_TEST_FAIL=wl-copy bash "$worker" paste-text paste < "$scratch/payload-text"
mkdir -- "$scratch/no-editor"
expect_failure 127 env PATH="$scratch/no-editor" CLIPBOARD_TEST_PAYLOAD="$scratch/payload" "$BASH" "$worker" paste-text copy < "$scratch/payload-text"

wait_for_record() {
  local record=$1 attempt
  for attempt in {1..50}; do
    [[ -s $record ]] && return 0
    sleep 0.1
  done
  fail "No record at $record."
}
printf 'Read https://example.com/docs?q=1 later\n' | expect_success "${payload_env[@]}" bash "$worker" open-text
wait_for_record "$scratch/payload/omarchy-launch-browser.args"
printf '%s\n' 1 'https://example.com/docs?q=1' | cmp -- - "$scratch/payload/omarchy-launch-browser.args" \
  || fail 'Opening a pinned link did not launch exactly its URL.'
printf '  example.org/path  ' | expect_success "${payload_env[@]}" bash "$worker" open-text
for attempt in {1..50}; do
  [[ $(sed -n 2p "$scratch/payload/omarchy-launch-browser.args") == https://example.org/path ]] && break
  sleep 0.1
done
[[ $(sed -n 2p "$scratch/payload/omarchy-launch-browser.args") == https://example.org/path ]] || fail 'A bare domain did not open as https.'
expect_success "${payload_env[@]}" bash "$worker" open-text < "$scratch/payload-text"
wait_for_record "$scratch/payload/editor.text"
cmp -- "$scratch/payload-text" "$scratch/payload/editor.text" || fail 'Opened pinned text differs from the payload.'
opened_file=$(sed -n 2p "$scratch/payload/omarchy-launch-editor.args")
open_directory=$pin_home/.local/state/omarchy/clipboard-open
[[ $opened_file == "$open_directory/clipboard."*.txt && $(stat -c '%a' -- "$opened_file") == 600 ]] \
  || fail 'Opened pinned text was not a private file in the clipboard-open directory.'
[[ $(stat -c '%a' -- "$open_directory") == 700 ]] || fail 'The clipboard-open directory is not private.'
opened_count() {
  local files=("$open_directory"/*)
  printf '%s' "${#files[@]}"
}
opened_before=$(opened_count)

# Missing or failing launchers are reported, and no text file is left behind.
mkdir -- "$scratch/minimal-bin"
for tool in head wc grep setsid mktemp mkdir chmod rm rmdir; do
  ln -s -- "$(command -v "$tool")" "$scratch/minimal-bin/$tool"
done
printf 'https://example.com/' > "$scratch/open-link"
expect_failure 127 env -u XDG_STATE_HOME HOME="$pin_home" PATH="$scratch/minimal-bin" "$BASH" "$worker" open-text < "$scratch/open-link"
expect_failure 1 "${payload_env[@]}" CLIPBOARD_TEST_FAIL=omarchy-launch-browser bash "$worker" open-text < "$scratch/open-link"
expect_failure 127 env -u XDG_STATE_HOME HOME="$pin_home" PATH="$scratch/minimal-bin" "$BASH" "$worker" open-text < "$scratch/payload-text"
[[ $(opened_count) == "$opened_before" ]] || fail 'A missing editor left a text file.'
expect_failure 1 "${payload_env[@]}" CLIPBOARD_TEST_FAIL=omarchy-launch-editor bash "$worker" open-text < "$scratch/payload-text"
[[ $(opened_count) == "$opened_before" ]] || fail 'A failing editor left a text file.'
# The editor launcher hands off to a detached uwsm-app that cannot report its own
# absence, so a missing uwsm-app is refused before anything is written.
mkdir -- "$scratch/editor-only-bin"
ln -s -- "$scratch/payload-bin/omarchy-launch-editor" "$scratch/editor-only-bin/omarchy-launch-editor"
expect_failure 127 env -u XDG_STATE_HOME HOME="$pin_home" CLIPBOARD_TEST_PAYLOAD="$scratch/payload" \
  PATH="$scratch/minimal-bin:$scratch/editor-only-bin" "$BASH" "$worker" open-text < "$scratch/payload-text"
[[ $(opened_count) == "$opened_before" ]] || fail 'A missing uwsm-app left a text file.'
[[ ! -e $scratch/payload/uwsm-app.args ]] || fail 'The worker started uwsm-app itself.'
mkdir -- "$scratch/browser-only-bin"
ln -s -- "$scratch/payload-bin/omarchy-launch-browser" "$scratch/browser-only-bin/omarchy-launch-browser"
rm -f -- "$scratch/payload/omarchy-launch-browser.args"
expect_failure 127 env -u XDG_STATE_HOME HOME="$pin_home" CLIPBOARD_TEST_PAYLOAD="$scratch/payload" \
  PATH="$scratch/minimal-bin:$scratch/browser-only-bin" "$BASH" "$worker" open-text < "$scratch/open-link"
[[ ! -e $scratch/payload/omarchy-launch-browser.args ]] || fail 'A link opened without uwsm-app available.'

# Input over 4 MiB is refused before anything is written; exactly 4 MiB opens.
head -c 4194305 /dev/zero | tr '\0' a > "$scratch/open-oversized"
expect_failure 1 "${payload_env[@]}" bash "$worker" open-text < "$scratch/open-oversized"
[[ $(opened_count) == "$opened_before" ]] || fail 'Oversized text left a text file.'
head -c 4194304 "$scratch/open-oversized" > "$scratch/open-limit"
expect_success "${payload_env[@]}" bash "$worker" open-text < "$scratch/open-limit"
cmp -- "$scratch/open-limit" "$scratch/payload/editor.text" || fail 'Text at the limit was not opened intact.'
long_url="https://example.com/$(head -c 8200 /dev/zero | tr '\0' a)"
printf '%s' "$long_url" > "$scratch/open-long-link"
expect_failure 1 "${payload_env[@]}" bash "$worker" open-text < "$scratch/open-long-link"

# XDG_STATE_HOME is honored like the stock helper, and must be absolute; a
# symlinked text directory is refused.
expect_success "${payload_env[@]}" XDG_STATE_HOME="$scratch/xdg-state" bash "$worker" open-text < "$scratch/payload-text"
[[ $(sed -n 2p "$scratch/payload/omarchy-launch-editor.args") == "$scratch/xdg-state/omarchy/clipboard-open/clipboard."*.txt ]] \
  || fail 'XDG_STATE_HOME was not used for opened text.'
[[ $(stat -c '%a' -- "$scratch/xdg-state/omarchy/clipboard-open") == 700 ]] || fail 'The XDG text directory is not private.'
expect_failure 1 "${payload_env[@]}" XDG_STATE_HOME=relative bash "$worker" open-text < "$scratch/payload-text"
mkdir -p -- "$scratch/link-state/omarchy" "$scratch/link-target"
ln -s -- "$scratch/link-target" "$scratch/link-state/omarchy/clipboard-open"
expect_failure 1 "${payload_env[@]}" XDG_STATE_HOME="$scratch/link-state" bash "$worker" open-text < "$scratch/payload-text"
link_target_children=("$scratch/link-target"/*)
(( ${#link_target_children[@]} == 0 )) || fail 'Opened text followed a symlinked directory.'
: | expect_failure 1 "${payload_env[@]}" bash "$worker" open-text
expect_failure 1 "${payload_env[@]}" bash "$worker" open-text extra < "$scratch/payload-text"
[[ ! -e $scratch/injected ]] || fail 'Opened pinned text was evaluated.'

# The fake controls only the editor boundary. All duplication, publication,
# permissions, waiting, signal handling, and cleanup use the real worker/coreutils.
mkdir -- "$scratch/editor-bin"
cat > "$scratch/editor-bin/omasnap" <<'CONTROLLED_EDITOR'
#!/usr/bin/env bash
set -eu
(( $# == 2 )) && [[ $1 == --file ]] || exit 2
filename=$2
printf '%s\n' "$filename" > "$CLIPBOARD_TEST_CONTROL/image"
printf 'controlled editor diagnostic\n'
if [[ ${CLIPBOARD_TEST_IMMEDIATE:-0} == 1 ]]; then exit 0; fi
exec {commands}<> "$CLIPBOARD_TEST_CONTROL/commands"
exec {events}<> "$CLIPBOARD_TEST_CONTROL/events"
# A real application can delay shutdown. Do not exit until the test releases us.
trap 'printf "signal\n" >&"$events"' HUP INT TERM
printf 'ready\n' >&"$events"
while :; do
  if ! IFS= read -r command <&"$commands"; then continue; fi
  case $command in
    # Omasnap saves a new PNG in the screenshot folder, never over its input.
    save) printf 'edited capture\0\377\n' > "$CLIPBOARD_TEST_CONTROL/saved.png"; printf 'saved\n' >&"$events" ;;
    succeed) exit 0 ;;
    fail) exit 37 ;;
    *) exit 2 ;;
  esac
done
CONTROLLED_EDITOR
chmod 700 -- "$scratch/editor-bin/omasnap"

mkdir -- "$scratch/invalid-suffix"
expect_failure 1 env PATH="$scratch/editor-bin:$PATH" CLIPBOARD_TEST_CONTROL="$scratch/invalid-suffix" CLIPBOARD_TEST_IMMEDIATE=1 bash "$worker" edit "$source" 'png/../../outside'
[[ ! -e $scratch/invalid-suffix/image ]] || fail 'An invalid suffix reached the editor.'
expect_failure 127 env PATH="$scratch/no-editor" "$BASH" "$worker" edit "$source" png

# A failed private copy for the editor must never leave an image or its directory.
mkdir -- "$scratch/failed-copy-bin"
cat > "$scratch/failed-copy-bin/cp" <<'FAILED_COPY'
#!/usr/bin/env bash
printf partial > "${@: -1}"
printf '%s\n' "${@: -1}" > "$CLIPBOARD_TEST_COPY_TARGET"
exit 1
FAILED_COPY
chmod 700 -- "$scratch/failed-copy-bin/cp"
expect_failure 1 env PATH="$scratch/failed-copy-bin:$scratch/editor-bin:$PATH" CLIPBOARD_TEST_COPY_TARGET="$scratch/failed-copy-target" CLIPBOARD_TEST_CONTROL="$scratch/invalid-suffix" CLIPBOARD_TEST_IMMEDIATE=1 bash "$worker" edit "$source" png
failed_editor_path=$(< "$scratch/failed-copy-target")
[[ ! -e $failed_editor_path && ! -e ${failed_editor_path%/*} ]] || fail 'A failed private copy leaked its image or directory.'
expect_original

expect_event() {
  local index=$1 expected=$2 event
  IFS= read -r -t 10 event <&"${event_fds[$index]}" || fail "Editor $index did not report $expected."
  [[ $event == "$expected" ]] || fail "Editor $index reported $event instead of $expected."
}

start_editor() {
  local index=$1 commands events image
  local control=$scratch/editor-$index
  mkdir -- "$control"
  mkfifo -- "$control/commands" "$control/events"
  exec {commands}<> "$control/commands"
  exec {events}<> "$control/events"
  command_fds[$index]=$commands
  event_fds[$index]=$events
  PATH="$scratch/editor-bin:$PATH" CLIPBOARD_TEST_CONTROL="$control" bash "$worker" edit "$source" png > "$control/stdout" 2> "$control/stderr" &
  worker_pids[$index]=$!
  expect_event "$index" ready
  IFS= read -r image < "$control/image"
  editor_paths[$index]=$image
  editor_directories[$index]=${image%/*}
  [[ $image != "$source" && ! $image -ef $source ]] || fail 'The editor was not isolated from the original.'
  cmp -- "$source" "$image" || fail 'The editor did not receive a complete byte duplicate.'
  [[ $(stat -c '%a' -- "$image") == 600 ]] || fail 'Editor duplicate must be private and writable, even for read-only originals.'
  [[ $(stat -c '%a' -- "${image%/*}") == 700 ]] || fail 'Editor directory is not private.'
  [[ ! -s $control/stdout ]] || fail 'The worker emitted success before the editor exited.'
}

finish_editor() {
  local index=$1 command=$2 expected_status=$3 actual=0
  local control=$scratch/editor-$index
  printf '%s\n' "$command" >&"${command_fds[$index]}"
  wait "${worker_pids[$index]}" || actual=$?
  worker_pids[$index]=
  (( actual == expected_status )) || fail "Editor $index: expected exit $expected_status, got $actual."
  [[ ! -e ${editor_paths[$index]} && ! -e ${editor_directories[$index]} ]] || fail 'Editor files remain after its child exited.'
  if (( expected_status == 0 )); then
    cmp -- "$scratch/ok" "$control/stdout" || fail 'Successful editor session did not emit exactly ok and a newline.'
  else
    [[ ! -s $control/stdout ]] || fail 'Failed editor session emitted success.'
  fi
  [[ $(< "$control/stderr") == *'controlled editor diagnostic'* ]] || fail 'Editor logs did not reach stderr.'
  expect_original
}

start_editor 0
start_editor 1
[[ ${editor_paths[0]} != "${editor_paths[1]}" ]] || fail 'Concurrent editor sessions share a file.'
printf 'save\n' >&"${command_fds[0]}"
expect_event 0 saved
printf 'edited capture\0\377\n' > "$scratch/edited-expected"
cmp -- "$scratch/edited-expected" "$scratch/editor-0/saved.png" || fail 'Saving did not produce the edited capture.'
cmp -- "$source" "${editor_paths[0]}" || fail 'Saving changed the private duplicate.'
expect_original

kill -TERM -- "${worker_pids[0]}"
expect_event 0 signal
[[ -f ${editor_paths[0]} ]] || fail 'SIGTERM deleted a live editor image.'
kill -0 -- "${worker_pids[0]}" || fail 'SIGTERM ended the worker before its editor exited.'
kill -HUP -- "${worker_pids[0]}"
expect_event 0 signal
[[ -f ${editor_paths[0]} ]] || fail 'A second signal deleted a live editor image.'
[[ ! -s $scratch/editor-0/stdout ]] || fail 'An interrupted live editor emitted success.'

finish_editor 1 succeed 0
[[ -f ${editor_paths[0]} ]] || fail 'One session cleaned another live editor image.'
finish_editor 0 succeed 143
start_editor 2
finish_editor 2 fail 37

# The worker's own interpreter resolution, so the descriptor-level regressions run
# against exactly the helper a save uses.
interpreter=/usr/bin/python3
[[ -x $interpreter ]] || fail 'The system Python 3 interpreter is unavailable.'
"$interpreter" -I -S -B "$repository/tests/clipboard-copy.py" || fail 'Copy helper regressions failed.'
"$interpreter" -I -S -B "$repository/tests/clipboard-pins.py" || fail 'Pinned-image helper regressions failed.'
"$interpreter" -I -S -B "$repository/tests/clipboard-store.py" || fail 'Store sync and image recovery regressions failed.'
# The favicon helper's regressions use a loopback TLS server and a throwaway test CA
# (openssl); none of them contacts the internet.
command -v openssl > /dev/null || fail 'openssl is required for the favicon helper regressions.'
"$interpreter" -I -S -B "$repository/tests/clipboard-favicon.py" || fail 'Favicon helper regressions failed.'

printf 'Clipboard file safety regressions passed.\n'
