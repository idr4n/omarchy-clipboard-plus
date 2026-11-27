#!/usr/bin/env bash

# This worker owns only its private editor duplicate, a pins-file staging file, and
# an opened pinned text's file until its editor launcher accepts it; a saved copy is staged in an anonymous inode that
# needs no cleanup. In particular, an interrupted wait is not evidence that Omasnap
# has stopped using its image.
set -u
umask 077

editor_directory=
editor_file=
editor_pid=
staging_file=
interrupted_status=0
interrupted_signal=
signal_count=0

fail() {
  printf 'Clipboard files: %s\n' "$1" >&2
  exit "${2:-1}"
}

valid_path() {
  [[ $1 == /* && ${#1} -le 4096 && $1 != *$'\r'* && $1 != *$'\n'* ]]
}

on_signal() {
  signal_count=$((signal_count + 1))
  if (( interrupted_status == 0 )); then
    interrupted_signal=$1
    interrupted_status=$2
  fi
  if [[ -n $editor_pid ]]; then
    kill -s "$1" -- "$editor_pid" 2>/dev/null || :
  fi
}

abort_if_interrupted() {
  if (( interrupted_status != 0 )); then
    exit "$interrupted_status"
  fi
}

wait_for_editor() {
  local previous_signal_count status
  while :; do
    previous_signal_count=$signal_count
    wait "$editor_pid"
    status=$?
    # Bash returns early from wait when a trapped signal arrives. Wait again for
    # the same child, including when it delays or ignores the forwarded signal.
    if (( signal_count == previous_signal_count )); then
      editor_pid=
      return "$status"
    fi
  done
}

finish() {
  local status=$?
  local editor_status
  trap - EXIT

  if [[ -n $editor_pid ]]; then
    wait_for_editor
    editor_status=$?
    if (( editor_status != 0 )); then
      printf 'Clipboard files: Omasnap exited with status %s.\n' "$editor_status" >&2
      if (( status == 0 )); then
        status=$editor_status
      fi
    fi
  fi

  # No editor is alive now. Do not let another handled signal interrupt cleanup.
  trap '' HUP INT TERM
  if (( interrupted_status != 0 )); then
    printf 'Clipboard files: Image action interrupted.\n' >&2
    if (( status == 0 )); then
      status=$interrupted_status
    fi
  fi
  if [[ -n $editor_file ]] && ! rm -f -- "$editor_file" 2>/dev/null; then
    printf 'Clipboard files: Unable to remove the private image.\n' >&2
    if (( status == 0 )); then status=1; fi
  fi
  if [[ -n $staging_file ]] && ! rm -f -- "$staging_file" 2>/dev/null; then
    printf 'Clipboard files: Unable to remove a staging file.\n' >&2
    if (( status == 0 )); then status=1; fi
  fi
  if [[ -n $editor_directory ]] && ! rmdir -- "$editor_directory" 2>/dev/null; then
    printf 'Clipboard files: Unable to remove the private image directory.\n' >&2
    if (( status == 0 )); then status=1; fi
  fi
  if (( status == 0 )); then
    printf 'ok\n'
  fi
  exit "$status"
}

# Locate a Python helper that ships next to this worker, which is invoked by absolute
# path from the plugin and by either form from the tests; the process cwd is unrelated.
locate_helper() {
  local worker_path=${BASH_SOURCE[0]:-$0} directory
  directory=${worker_path%/*}
  [[ $directory != "$worker_path" ]] || directory=.
  helper=$directory/$1
  [[ -f $helper && -r $helper ]] || fail "The helper $1 is missing."
  interpreter=/usr/bin/python3
  [[ -x $interpreter ]] || fail 'The system Python 3 interpreter is unavailable.' 127
}

# Run a located helper with the system Python's isolated, site-free startup. The
# helper prints its own diagnostic and exits 1; any other failure status means it
# died before reporting, so this worker explains it.
run_helper() {
  local message=$1 helper_status=0
  shift
  abort_if_interrupted
  "$interpreter" -I -S -B "$helper" "$@" || helper_status=$?
  if (( helper_status != 0 )); then
    (( helper_status == 1 )) || fail "$message" "$helper_status"
    exit 1
  fi
}

# The process group this worker belongs to, from /proc (bash has no variable for it).
process_group() {
  local fields
  fields=$(< "/proc/$$/stat") || return 1
  fields=${fields##*) }
  read -r _ _ fields _ <<< "$fields"
  printf '%s\n' "$fields"
}

# Pins jobs run as the leader of their own process group, so Clipboard.qml's watchdog
# can stop the worker together with every child it started (stop-group) instead of
# killing only this shell and orphaning them. setsid execs in place when its caller
# is not a group leader, so the process ID the overlay holds stays the same.
case ${1-} in
  pin-image|unpin-image|write-pins)
    if [[ $(process_group) != "$$" ]]; then
      [[ -z ${CLIPBOARD_PLUS_OWN_GROUP-} ]] || fail 'Unable to start the worker in its own process group.'
      command -v setsid > /dev/null 2>&1 || fail 'setsid is unavailable.' 127
      export CLIPBOARD_PLUS_OWN_GROUP=1
      exec setsid -- "${BASH:-bash}" "${BASH_SOURCE[0]}" "$@"
    fi
    ;;
esac

trap 'on_signal HUP 129' HUP
trap 'on_signal INT 130' INT
trap 'on_signal TERM 143' TERM
trap finish EXIT

# Clipboard Plus's own state lives next to the stock history. The locations are
# fixed here, never taken from arguments, so these operations cannot be pointed
# at another file.
state_directory=${HOME-}/.local/state/omarchy
pins_file=$state_directory/clipboard-plus-pins.json
pins_images=$state_directory/clipboard-plus-pins
max_pins_bytes=4194304
image_suffix='png|jpg|jpeg|webp|gif|bmp|tif|tiff'

case ${1-} in
  check) (( $# == 2 )) || fail 'Expected check SOURCE.' ;;
  copy) (( $# == 3 )) || fail 'Expected copy SOURCE DESTINATION.' ;;
  edit) (( $# == 3 )) || fail 'Expected edit SOURCE SUFFIX.' ;;
  pin-image) (( $# == 3 )) || fail 'Expected pin-image SOURCE SUFFIX.' ;;
  unpin-image) (( $# == 2 )) || fail 'Expected unpin-image PATH.' ;;
  read-pins) (( $# == 1 )) || fail 'Expected read-pins.' ;;
  paste-text) (( $# == 2 )) || fail 'Expected paste-text copy|paste.' ;;
  open-text) (( $# == 1 )) || fail 'Expected open-text.' ;;
  write-pins) (( $# == 1 )) || fail 'Expected write-pins.' ;;
  stop-group) (( $# == 3 )) || fail 'Expected stop-group PID TOKEN.' ;;
  *) fail 'Unknown file operation.' ;;
esac
case $1 in
  pin-image|unpin-image|read-pins|write-pins|open-text)
    [[ ${HOME-} == /* ]] || fail 'HOME must be an absolute path.' ;;
esac

case $1 in
  stop-group)
    # The watchdog for a pins job. Clipboard.qml gives each pins job a random token
    # in its environment (CLIPBOARD_PLUS_JOB_TOKEN). The group is signalled only
    # while one of its members verifiably carries that exact token, so a reused
    # process group number, or any other group, is never touched. TERM first so the
    # worker's EXIT trap removes its staging file, KILL after a grace period, and
    # return once no member with the token remains, so the overlay's re-read cannot
    # race an orphaned child (a late mv, or an unpin of a re-pinned image).
    trap - EXIT
    group=$2
    token=$3
    [[ $group =~ ^[1-9][0-9]{0,9}$ ]] && (( group > 1 )) || fail 'Expected a process group ID.'
    [[ $token =~ ^[0-9a-f]{32}$ ]] || fail 'Expected a 32-digit hexadecimal job token.'
    [[ $group != "$(process_group)" ]] || fail 'Refusing to stop the worker'\''s own process group.'
    command -v pgrep > /dev/null 2>&1 || fail 'pgrep is unavailable.' 127
    verified_member() {
      local member
      for member in $(pgrep -g "$group" 2> /dev/null); do
        # grep opens the file itself so 2> /dev/null covers a member that just
        # exited, and -z matches whole NUL-separated entries, not lines inside values.
        grep -qzxF -- "CLIPBOARD_PLUS_JOB_TOKEN=$token" "/proc/$member/environ" 2> /dev/null \
          && return 0
      done
      return 1
    }
    for signal in TERM KILL; do
      verified_member || exit 0
      kill -s "$signal" -- "-$group" 2> /dev/null || exit 0
      for (( attempt = 0; attempt < 20; attempt++ )); do
        verified_member || exit 0
        sleep 0.1
      done
    done
    fail 'The stopped job did not exit.'
    ;;
  paste-text)
    # A pinned text payload arrives on stdin only, never as an argument. This mirrors
    # omarchy-clipboard-paste-text for a history entry: copy, then Shift+Insert.
    case $2 in
      copy|paste) ;;
      *) fail 'Expected copy or paste.' ;;
    esac
    command -v wl-copy > /dev/null 2>&1 || fail 'wl-copy is unavailable.' 127
    # wl-copy keeps serving the selection in the background; it must not hold the
    # worker's output open.
    wl-copy > /dev/null 2>&1 || fail 'Unable to copy the pinned text.'
    if [[ $2 == paste ]]; then
      sleep 0.15
      wtype -M shift -k Insert -m shift 2>/dev/null || :
    fi
    exit 0
    ;;
  open-text)
    # The same decision as omarchy-clipboard-open for a text entry, with the payload
    # read from stdin: the first web link (or a bare domain) opens in the browser,
    # anything else opens as a private text file in the editor. Each launcher runs in
    # its own session and is waited for, so a missing launcher or a failure inside
    # the launcher script itself is reported. Both launchers then hand the app to
    # uwsm-app in a detached session (omarchy-launch-editor ends in
    # `exec setsid uwsm-app`, which forks and returns 0), so a failure of the editor
    # or browser app itself is not visible here, as with the stock clipboard opener.
    # The worker never waits for the editor session.
    state_home=${XDG_STATE_HOME:-$HOME/.local/state}
    [[ $state_home == /* ]] || fail 'XDG_STATE_HOME must be an absolute path.'
    # head's own status is checked; the sentinel only preserves trailing newlines.
    text=$(head -c "$((max_pins_bytes + 1))" && printf x) || fail 'Unable to receive the pinned text.'
    text=${text%x}
    bytes=$(printf '%s' "$text" | wc -c) || fail 'Unable to measure the pinned text.'
    (( bytes > 0 )) || fail 'Received no pinned text.'
    (( bytes <= max_pins_bytes )) || fail 'Pinned text exceeds the 4 MiB limit.'
    url=$(grep -Eom1 'https?://[^[:space:]"'\''<>]+' <<< "$text" || :)
    if [[ -z $url && $text =~ ^[[:space:]]*([[:alnum:]][[:alnum:].-]+\.[[:alpha:]]{2,})(/[^[:space:]]*)?[[:space:]]*$ ]]; then
      url="https://${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
    fi
    if [[ -n $url ]]; then
      (( ${#url} <= 8192 )) || fail 'The link is too long to open.'
      command -v omarchy-launch-browser > /dev/null 2>&1 || fail 'omarchy-launch-browser is unavailable.' 127
      # Without an open browser window to take the link, the launcher starts one
      # through a detached `systemd-run ... uwsm-app` that cannot report its absence.
      command -v uwsm-app > /dev/null 2>&1 || fail 'uwsm-app is unavailable.' 127
      setsid -w omarchy-launch-browser "$url" < /dev/null > /dev/null 2>&1 || fail 'The browser launcher failed.'
      exit 0
    fi
    command -v omarchy-launch-editor > /dev/null 2>&1 || fail 'omarchy-launch-editor is unavailable.' 127
    # The launcher's detached `setsid uwsm-app` cannot report a missing uwsm-app.
    command -v uwsm-app > /dev/null 2>&1 || fail 'uwsm-app is unavailable.' 127
    # Opened texts live where the stock helper keeps its own and persist like them.
    open_directory=$state_home/omarchy/clipboard-open
    [[ ! -L $open_directory ]] || fail 'The text directory is a symlink.'
    mkdir -p -- "$open_directory" || fail 'Unable to create the text directory.'
    [[ -d $open_directory && ! -L $open_directory && -O $open_directory ]] \
      || fail 'The text directory is not a directory of this user.'
    chmod 700 -- "$open_directory" || fail 'Unable to make the text directory private.'
    # Registered for removal until the editor launcher has accepted it.
    staging_file=$(mktemp --tmpdir="$open_directory" clipboard.XXXXXX.txt) || fail 'Unable to create the text file.'
    printf '%s' "$text" > "$staging_file" || fail 'Unable to write the text file.'
    abort_if_interrupted
    setsid -w omarchy-launch-editor "$staging_file" < /dev/null > /dev/null 2>&1 || fail 'The editor launcher failed.'
    staging_file=
    exit 0
    ;;
  read-pins)
    # Bounded read: one byte over the limit lets the caller refuse an oversized
    # file without parsing it. Status 3 means there is no pins file yet (no pins,
    # writable); an existing empty file is read as it is and refused by the caller.
    trap - EXIT
    if [[ ! -e $pins_file && ! -L $pins_file ]]; then
      exit 3
    fi
    exec head -c "$((max_pins_bytes + 1))" -- "$pins_file"
    ;;
  write-pins)
    # The complete version-2 store arrives on stdin and replaces the pins file
    # atomically: a private staging file in the same directory is checked, then
    # renamed over it.
    mkdir -p -- "$state_directory" || fail 'Unable to create the state directory.'
    # A write killed outright cannot remove its staging file. Sweep this user's
    # stale ones; a minute's age spares a concurrent writer's file.
    find "$state_directory" -maxdepth 1 -type f -user "$UID" -name '.clipboard-plus-pins.json.??????????' \
      -mmin +1 -delete 2>/dev/null || :
    staging_file=$(mktemp -- "$state_directory/.clipboard-plus-pins.json.XXXXXXXXXX") || fail 'Unable to stage pinned entries.'
    head -c "$((max_pins_bytes + 1))" > "$staging_file" || fail 'Unable to receive pinned entries.'
    size=$(stat -c '%s' -- "$staging_file") || fail 'Unable to stage pinned entries.'
    (( size > 0 )) || fail 'Received no pinned entries.'
    (( size <= max_pins_bytes )) || fail 'Pinned entries exceed the 4 MiB limit.'
    # A truncated transfer or older format cannot pass: the document must be a
    # complete version-2 store with items, pinned, and lists arrays.
    jq -e 'type == "object" and .version == 2 and (.items | type == "array") and (.pinned | type == "array") and (.lists | type == "array")' -- "$staging_file" > /dev/null 2>&1 \
      || fail 'Received pinned entries are not a complete pins document.'
    sync -- "$staging_file" || fail 'Unable to flush pinned entries.'
    abort_if_interrupted
    mv -f -T -- "$staging_file" "$pins_file" || fail 'Unable to replace the pinned entries file.'
    staging_file=
    sync -- "$state_directory" || fail 'Unable to flush the pins directory.'
    exit 0
    ;;
  unpin-image)
    # Only a content-named file directly inside the pinned-image directory can be
    # removed; anything else is refused here and again, by descriptor, in the helper.
    target=$2
    name=${target##*/}
    [[ ${target%/*} == "$pins_images" && $name =~ ^[0-9a-f]{64}\.($image_suffix)$ ]] \
      || fail 'Refusing to remove a file outside the pinned-image directory.'
    locate_helper ClipboardPins.py
    run_helper 'Unable to remove the pinned image safely.' unpin "$pins_images" "$target"
    exit 0
    ;;
esac

source=$2
valid_path "$source" || fail 'Source must be an absolute path of at most 4096 characters without line breaks.'
[[ -f $source && -r $source ]] || fail 'Source is not a readable regular file.'
abort_if_interrupted

case $1 in
  check)
    ;;
  copy)
    destination=$3
    valid_path "$destination" || fail 'Destination must be an absolute path of at most 4096 characters without line breaks.'
    parent=${destination%/*}
    parent=${parent:-/}
    name=${destination##*/}
    [[ -n $name && $name != . && $name != .. ]] || fail 'Destination must name a new file inside a directory.'
    [[ -d $parent ]] || fail 'Destination parent is not an existing directory.'
    # Advisory only: publication refuses every existing name atomically. Reporting a
    # visible conflict here avoids staging a copy that could never be published.
    [[ ! -e $destination && ! -L $destination ]] || fail 'Destination already exists; existing files are never replaced.'
    locate_helper ClipboardCopy.py
    # The helper holds the source, the destination directory, and an anonymous
    # O_TMPFILE staging inode open for the whole copy, then publishes the staged
    # inode with one linkat through /proc/self/fd. No staging pathname ever exists,
    # so no other process can substitute the published bytes, an existing
    # destination is never replaced, and a failed copy leaves nothing to remove.
    run_helper 'Unable to save the copy safely.' "$source" "$parent" "$name"
    ;;
  pin-image)
    [[ $3 =~ ^($image_suffix)$ ]] || fail 'Unsupported image suffix.'
    locate_helper ClipboardPins.py
    # The helper holds the source and the private pinned-image directory by
    # descriptor, stages in an anonymous inode, names it by the SHA-256 of the staged
    # bytes, and publishes it with linkat. It prints the published path.
    run_helper 'Unable to pin the image safely.' pin "$pins_images" "$source" "$3"
    ;;
  edit)
    case $3 in
      png|jpg|jpeg|webp|gif|bmp|tif|tiff) suffix=$3 ;;
      *) fail 'Unsupported image suffix.' ;;
    esac
    command -v omasnap >/dev/null 2>&1 || fail 'Omasnap is unavailable.' 127
    # Omasnap never receives the original: it edits a private duplicate under a fixed
    # ASCII name. Its Save writes a new timestamped PNG to the screenshot folder and
    # Copy uses the clipboard, so the duplicate is only an input and is removed on exit.
    editor_directory=$(mktemp --directory -- /tmp/clipboard-plus.XXXXXXXXXX) || fail 'Unable to create a private image directory.'
    editor_file=$editor_directory/image.$suffix
    abort_if_interrupted
    # Precreate with mode 600: even a read-only source must yield a writable copy.
    : > "$editor_file" || fail 'Unable to create a private image.'
    cp --no-target-directory -- "$source" "$editor_file" 2>/dev/null || fail 'Unable to copy the source image.'
    abort_if_interrupted
    # --file runs the editor in this process (a running capture overlay is stopped),
    # so waiting for this child covers the whole editing session.
    omasnap --file "$editor_file" >&2 &
    editor_pid=$!
    # A signal can arrive between launching the child and recording its PID.
    if (( interrupted_status != 0 )); then
      kill -s "$interrupted_signal" -- "$editor_pid" 2>/dev/null || :
    fi
    ;;
esac

# The exit handler waits for the actual editor, cleans only owned paths, and emits
# the single success line only after both the operation and cleanup have succeeded.
exit 0
