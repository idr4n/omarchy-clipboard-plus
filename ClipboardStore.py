"""Fixed-path storage operations for ClipboardFiles.sh (Linux).

Reads prepend an ASCII line "<fingerprint> <legacy state>\n" to the bounded
payload. Status 3 means absent, status 4 refuses an obsolete expectation. A
successful write prints its new fingerprint followed by "ok".
"""

import contextlib
import ctypes
import errno
import fcntl
import functools
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
import time

# The worker uses isolated Python. Import only from the installed plugin directory.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import ClipboardPins as images

MAX_BYTES = 4 * 1024 * 1024
STORE = "saved-items.json"
OLD_STORE = "clipboard-plus-pins.json"
OLD_IMAGES = "clipboard-plus-pins"
STAGING = re.compile(r"\.saved-items\.json\.[a-zA-Z0-9]{10}\Z")
READ_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY


class Changed(Exception):
    pass


def fingerprint(info):
    return f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"


def current(path):
    try:
        return fingerprint(os.lstat(path))
    except FileNotFoundError:
        return "absent"


def cleanup_pending(old_path):
    try:
        marker = os.lstat(old_path + ".cleanup-pending")
    except FileNotFoundError:
        return False
    return (stat.S_ISREG(marker.st_mode) and marker.st_uid == os.getuid()
            and marker.st_nlink == 1 and marker.st_size == 0)


def legacy_state(path):
    # The local marker spans the backup rename and the verified cleanup pass.
    try:
        if current(path) != "absent":
            return 3 if current(path + ".migrated") != "absent" else 1
        backup = os.lstat(path + ".migrated")
        if stat.S_ISREG(backup.st_mode) and backup.st_uid == os.getuid() and cleanup_pending(path):
            return 2
    except FileNotFoundError:
        pass
    except OSError:
        return 1
    return 0


def check_store_file(info, private):
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
        raise ValueError("Expected a saved-items file owned by this user.")
    if private and info.st_nlink != 1:
        raise ValueError("Expected a singly linked saved-items file.")


def read(path, legacy, private=False):
    try:
        fd = os.open(path, READ_FLAGS)
    except PermissionError:
        if not private:
            raise
        # A mode such as 000 prevents even an owner from opening for reading.
        # Linux O_PATH pins the inode so its proc descriptor can restore access.
        handle = os.open(path, os.O_PATH | os.O_NOFOLLOW)
        try:
            check_store_file(os.fstat(handle), private)
            held = f"/proc/self/fd/{handle}"
            os.chmod(held, 0o600)
            fd = os.open(held, os.O_RDONLY)
        finally:
            os.close(handle)
    except FileNotFoundError:
        print("absent", legacy)
        return 3
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        check_store_file(info, private)
        if private and stat.S_IMODE(info.st_mode) != 0o600:
            os.fchmod(fd, 0o600)
        token = fingerprint(info)
        payload = stream.read(MAX_BYTES + 1)
        if fingerprint(os.fstat(fd)) != token:
            raise ValueError("Saved items changed while being read.")
        if len(payload) <= MAX_BYTES:
            payload.decode("utf-8")  # Qt would silently substitute invalid bytes.
    sys.stdout.buffer.write(f"{token} {legacy}\n".encode("ascii"))
    sys.stdout.buffer.write(payload)
    return 0


def require_current(path, expected, private=True):
    if expected != "absent":
        # Ownership and permissions can change without changing a fingerprint.
        try:
            fd = os.open(path, READ_FLAGS)
        except OSError:
            if current(path) != expected:
                raise Changed() from None
            raise
        try:
            info = os.fstat(fd)
            if fingerprint(info) != expected:
                raise Changed()
            check_store_file(info, private)
        finally:
            os.close(fd)
    if current(path) != expected:
        raise Changed()


def rename_no_replace(source, target, directory):
    # Linux renameat2 with RENAME_NOREPLACE. -100 is AT_FDCWD when using
    # absolute paths; staged names instead use the pinned data directory.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(directory, os.fsencode(source), directory, os.fsencode(target), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def write(directory, expected):
    # Like the shell worker, defer TERM while a child exits. SIGKILL can strand a
    # stage; sweep only old private staging names on the next write.
    interrupted = False
    publishing = False

    def stop(*_):
        nonlocal interrupted
        if publishing:
            raise InterruptedError("Saved-items write interrupted.")
        interrupted = True

    for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, stop)
    with os.scandir(directory) as entries:
        for entry in entries:
            if STAGING.fullmatch(entry.name):
                try:
                    info = entry.stat(follow_symlinks=False)
                    if (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                            and info.st_mtime < time.time() - 120):
                        os.unlink(entry.name, dir_fd=directory)
                except FileNotFoundError:
                    pass
    name = ".saved-items.json." + secrets.token_hex(5)
    fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600, dir_fd=directory)
    created = os.fstat(fd)
    try:
        with os.fdopen(fd, "w+b") as stage:
            subprocess.run(["head", "-c", str(MAX_BYTES + 1)], stdout=stage, check=True)
            info = os.fstat(fd)
            if not 0 < info.st_size <= MAX_BYTES:
                raise ValueError("Saved items must fit in 4 MiB.")
            staged = fingerprint(info)
            stage.seek(0)
            shape = ('type == "object" and .version == 2 and '
                     '([.items,.pinned,.lists] | all(type == "array"))')
            subprocess.run(["jq", "-es", "length == 1 and (.[0] | " + shape + ")"],
                           stdin=stage, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
            os.fsync(fd)
            # Local workers serialize this check and rename. Syncthing does not
            # take this lock, so compare directly before the atomic replacement.
            publishing = True
            if interrupted:
                raise InterruptedError("Saved-items write interrupted.")
            fcntl.flock(directory, fcntl.LOCK_EX)
            path = f"/proc/self/fd/{directory}/{STORE}"
            if current(f"/proc/self/fd/{directory}/{name}") != staged:
                raise ValueError("Staged saved items changed before publication.")
            require_current(path, expected)
            if expected == "absent":
                try:
                    rename_no_replace(name, STORE, directory)
                except FileExistsError:
                    raise Changed() from None
            else:
                os.replace(name, STORE, src_dir_fd=directory, dst_dir_fd=directory)
            name = None
            os.fsync(directory)
            print(staged)
    finally:
        publishing = False
        if name is not None:
            try:
                if os.path.samestat(created, os.stat(name, dir_fd=directory, follow_symlinks=False)):
                    os.unlink(name, dir_fd=directory)
            except FileNotFoundError:
                pass


def migrate_image(source_dir, dest, name):
    if not images.CONTENT_NAME.fullmatch(name):
        raise ValueError("Invalid old image name.")
    with contextlib.ExitStack() as stack:
        old = images._open_directory(source_dir, False)
        if old is not None:
            stack.callback(os.close, old)
            try:
                source = os.open(name, READ_FLAGS, dir_fd=old)
            except FileNotFoundError:
                pass
            else:
                stack.callback(os.close, source)
                info = os.fstat(source)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
                    raise ValueError("Expected an old image owned by this user.")
                images.pin(dest, f"/proc/self/fd/{source}", name.split(".")[1], expected_name=name)
                return
        # The source may have been cleaned up or never existed on this machine.
        new = images._open_directory(dest, False)
        if new is not None:
            stack.callback(os.close, new)
            images._verify_existing(new, name, name.split(".")[0], missing_ok=True)


def retire(old_path, old_images, dest, new_path, expected_old, expected_new):
    with contextlib.ExitStack() as stack:
        old = images._open_directory(old_images, False)
        if old is not None:
            stack.callback(os.close, old)
        new = images._open_directory(dest, False)
        if new is not None:
            stack.callback(os.close, new)
        require_current(new_path, expected_new)
        require_current(old_path, expected_old, private=False)
        marker = old_path + ".cleanup-pending"
        state = os.open(os.path.dirname(old_path), os.O_DIRECTORY | os.O_RDONLY)
        stack.callback(os.close, state)
        if expected_old == "absent":
            if legacy_state(old_path) != 2:
                return
        else:
            if current(old_path + ".migrated") != "absent":
                raise ValueError("A migrated backup already exists; the old file was left in place.")
            if old is not None:
                try:
                    os.close(os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
                except FileExistsError:
                    if not cleanup_pending(old_path):
                        raise ValueError("Unexpected migration cleanup marker.") from None
                os.fsync(state)
            try:
                rename_no_replace(old_path, old_path + ".migrated", -100)
            except FileExistsError:
                raise ValueError("A migrated backup already exists; the old file was left in place.") from None
            os.fsync(state)
        if old is not None and new is not None:
            with os.scandir(old) as entries:
                for entry in entries:
                    if not images.CONTENT_NAME.fullmatch(entry.name):
                        continue
                    digest = entry.name.split(".")[0]
                    try:
                        destination = images._verify_existing(new, entry.name, digest)
                        verified = images._verify_existing(old, entry.name, digest, require_private=False)
                        linked = os.stat(entry.name, dir_fd=new, follow_symlinks=False)
                        if not os.path.samestat(destination, linked) or destination.st_ctime_ns != linked.st_ctime_ns:
                            continue
                    except (images.PinError, FileNotFoundError):
                        continue
                    images._unpin_at(old, entry.name, verified)
        if old is not None and os.path.samestat(os.lstat(old_images), os.fstat(old)):
            try:
                os.rmdir(old_images)
            except OSError as error:
                if error.errno != errno.ENOTEMPTY:
                    raise
        if cleanup_pending(old_path):
            os.unlink(marker)
        os.fsync(state)


def main(operation, args):
    home = os.environ["HOME"]
    data = os.path.join(home, ".local/share/io.github.idr4n.clipboard-plus")
    state = os.path.join(home, ".local/state/omarchy")
    old_file = os.path.join(state, OLD_STORE)
    old_images = os.path.join(state, OLD_IMAGES)
    if operation == "read-old-pins":
        return read(old_file, 0)
    if operation == "read-pins":
        legacy = legacy_state(old_file)
    directory = images._open_directory(data, operation in ("write-pins", "pin-image", "migrate-image"))
    if directory is None:
        if operation == "read-pins":
            print("absent", legacy)
            return 3
        if operation == "unpin-image" and args[1] == "absent":
            print("ok")
            return 0
        raise Changed()
    try:
        root = f"/proc/self/fd/{directory}"
        dest = os.path.join(root, "images")
        path = os.path.join(root, STORE)
        if operation in ("read-pins", "write-pins", "migrate-image"):
            image_dir = images._open_directory(dest, operation != "read-pins")
            if image_dir is not None:
                os.close(image_dir)
        if operation == "read-pins":
            return read(path, legacy, private=True)
        if operation == "write-pins":
            write(directory, args[0])
        elif operation == "pin-image":
            copy, created = images.pin(dest, *args)
            print("created" if created else "reused")
            print(os.path.join(data, "images", os.path.basename(copy)))
        elif operation == "unpin-image":
            if os.path.dirname(args[0]) != os.path.join(data, "images"):
                raise ValueError("Expected a private image in the data directory.")
            fcntl.flock(directory, fcntl.LOCK_EX)
            check_store = functools.partial(require_current, path, args[1])
            check_store()
            images.unpin(dest, os.path.join(dest, os.path.basename(args[0])), before_unlink=check_store)
        elif operation == "migrate-image":
            migrate_image(old_images, dest, args[0])
        elif operation == "retire-old-store":
            fcntl.flock(directory, fcntl.LOCK_EX)
            retire(old_file, old_images, dest, path, *args)
        else:
            raise ValueError("Unknown store operation.")
    finally:
        os.close(directory)
    if operation in ("write-pins", "migrate-image", "retire-old-store", "pin-image", "unpin-image"):
        print("ok")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1], sys.argv[2:]))
    except Changed:
        print("Clipboard files: Saved items changed.", file=sys.stderr)
        sys.exit(4)
    except (ValueError, OSError, images.PinError, subprocess.SubprocessError) as error:
        print("Clipboard files:", error, file=sys.stderr)
        sys.exit(1)
