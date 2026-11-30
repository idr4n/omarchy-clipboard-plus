"""Fixed-path storage operations for ClipboardFiles.sh (Linux).

Reads prepend an ASCII line "<fingerprint> <legacy state>[ <conflict name> ...]\n" to the bounded
payload. Status 3 means absent and status 4 refuses an obsolete expectation.
During conflict cleanup, status 4 refers to the copy and status 5 to the main
store. While pruning released images, status 4 means the main store changed.
A successful write prints its new fingerprint followed by "ok".
"""

import contextlib
import ctypes
import errno
import fcntl
import functools
import heapq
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
CONFLICT = re.compile(r"saved-items\.sync-conflict-[0-9]{8}-[0-9]{6}-[A-Z2-7]{7}\.json")
RELEASED = "clipboard-plus-released"
OLD_IMAGES = "clipboard-plus-pins"
STAGING = re.compile(r"\.saved-items\.json\.[a-zA-Z0-9]{10}\Z")
FINGERPRINT = re.compile(r"absent|[0-9]+:[0-9]+:[0-9]+:-?[0-9]+")
READ_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY


class Changed(Exception):
    pass


class KeepReleased(Exception):
    """A conflict copy may still reference a released image; prune nothing more."""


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


def conflict_names(directory):
    def matching(entries):
        for entry in entries:
            if CONFLICT.fullmatch(entry.name):
                try:
                    info = entry.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid():
                    yield entry.name

    # Open a fresh stream on the pinned inode: os.scandir(fd) shares the open
    # file description, which on btrfs hides entries created after os.open.
    with os.scandir(f"/proc/self/fd/{directory}") as entries:
        return heapq.nsmallest(20, matching(entries))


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
                if restore_image(dest, (lambda: old,), name):
                    return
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


def open_dir(stack, path, create=False):
    fd = images._open_directory(path, create)
    if fd is not None:
        stack.callback(os.close, fd)
    return fd


def recovery_source(stack, path):
    # Opened on first use. A source that cannot be opened safely (a symlink, another
    # owner, not a directory) is skipped, so the other sources can still serve.
    @functools.cache
    def opened():
        try:
            return open_dir(stack, path)
        except (images.PinError, OSError):
            return None
    return opened


def candidate_names(name):
    digest, suffix = name.split(".")
    yield name
    for other in sorted(images.SUFFIXES - {suffix}):
        yield digest + "." + other


def prune_released(directory, names, guard):
    # GUARD runs before each unlink: a newer store or a conflict copy may reference
    # an image this read considered unreferenced.
    if directory is None:
        return
    referenced = {name.split(".")[0] for name in names}
    cutoff = time.time() - 30 * 86400
    with os.scandir(directory) as entries:
        for entry in entries:
            if not images.CONTENT_NAME.fullmatch(entry.name) or entry.name.split(".")[0] in referenced:
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                    and info.st_nlink == 1 and info.st_mtime < cutoff):
                images._unpin_at(directory, entry.name, info, before_unlink=guard)


def prune_guard(directory, path, expected):
    def guard():
        require_current(path, expected)
        if directory is not None and conflict_names(directory):
            raise KeepReleased()
    return guard


def prune_safely(directory, names, guard):
    with contextlib.suppress(KeepReleased):
        prune_released(directory, names, guard)


def release_image(dest, released, name, check_store):
    if not images.CONTENT_NAME.fullmatch(name):
        raise ValueError("Invalid private image name.")
    with contextlib.ExitStack() as stack:
        source = open_dir(stack, dest)
        backup = open_dir(stack, released, True)
        if source is not None:
            verified = images._verify_existing(source, name, name.split(".")[0], missing_ok=True)
            if verified is not None:
                move_to_released(source, backup, released, name, verified, check_store)


def move_to_released(source, backup, released, name, verified, check_store):
    digest, suffix = name.split(".")
    src = f"/proc/self/fd/{source}/{name}"
    dst = f"/proc/self/fd/{backup}/{name}"
    # Stamp before rename so a cancellation immediately after the move
    # cannot leave a newly released image eligible for expiry.
    with os.fdopen(os.open(src, READ_FLAGS), "rb") as held:
        if not same_version(os.fstat(held.fileno()), verified):
            raise Changed()
        # A legacy copy can have extra links or broader permissions. Publish a
        # fresh private inode in that case without modifying its other links.
        copy = verified.st_nlink != 1 or stat.S_IMODE(verified.st_mode) != images.PRIVATE_FILE
        if not copy:
            os.utime(held.fileno())
            verified = os.fstat(held.fileno())
            if not same_version(os.lstat(src), verified):
                raise Changed()
            check_store()
            try:
                rename_no_replace(src, dst, -100)
            except FileExistsError:
                pass
            except OSError as error:
                if error.errno != errno.EXDEV:
                    raise
                copy = True
            else:
                images._sync_directory(backup)
                images._sync_directory(source)
                return
        if copy:
            images.pin(released, f"/proc/self/fd/{held.fileno()}", suffix, expected_name=name)
        # Existing release or cross-device copy: verify and refresh it
        # before surrendering the source. Keep both on any uncertainty.
        twin = images._verify_existing(backup, name, digest)
        with os.fdopen(os.open(dst, READ_FLAGS), "rb") as target:
            if not same_version(os.fstat(target.fileno()), twin):
                raise Changed()
            os.utime(target.fileno())
            if not same_version(os.lstat(dst), os.fstat(target.fileno())):
                raise Changed()
            images._unpin_at(source, name, verified, before_unlink=check_store)


def same_version(left, right):
    return os.path.samestat(left, right) and left.st_ctime_ns == right.st_ctime_ns


def restore_image(dest, sources, name):
    # SOURCES are callables that return an open directory, or None when unavailable.
    digest, suffix = name.split(".")
    for source_dir in sources:
        directory = source_dir()
        if directory is None:
            continue
        for candidate in candidate_names(name):
            try:
                source = os.open(candidate, READ_FLAGS, dir_fd=directory)
            except (FileNotFoundError, PermissionError):
                continue
            except OSError as error:
                if error.errno == errno.ELOOP:
                    continue
                raise
            try:
                info = os.fstat(source)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
                    continue
                try:
                    images.pin(dest, f"/proc/self/fd/{source}", suffix, expected_name=name)
                except images.ContentMismatch:
                    continue
                return True
            finally:
                os.close(source)
    return False


def restore_images(dest, released, legacy, names, guard):
    with contextlib.ExitStack() as stack:
        backup = recovery_source(stack, released)
        new = open_dir(stack, dest)
        missing = []
        for name in names:
            if new is None:
                missing.append(name)
                continue
            try:
                info = os.stat(name, dir_fd=new, follow_symlinks=False)
            except FileNotFoundError:
                missing.append(name)
            else:
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
                    print("!" + name)  # Present but unsafe to use as a saved image.
        if missing:
            sources = (backup, recovery_source(stack, legacy), lambda: new)
            for name in missing:
                if not restore_image(dest, sources, name):
                    print(name)
        if guard is not None:
            prune_safely(backup(), names, guard)


def read_image_names():
    # At most 1,000 saved items, each SHA-256 plus a dot, suffix and newline.
    data = sys.stdin.buffer.read(70001)
    text = data.decode("ascii").removesuffix("\n")
    names = text.split("\n") if text else []
    if len(data) > 70000 or len(names) > 1000 or any(not images.CONTENT_NAME.fullmatch(n) for n in names):
        raise ValueError("Invalid referenced image names.")
    return list(dict.fromkeys(names))


def retire(old_path, old_images, dest, released, new_path, expected_old, expected_new):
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
            backup = None
            check_store = functools.partial(require_current, new_path, expected_new)
            with os.scandir(old) as entries:
                for entry in entries:
                    if not images.CONTENT_NAME.fullmatch(entry.name):
                        continue
                    digest = entry.name.split(".")[0]
                    try:
                        verified = images._verify_existing(old, entry.name, digest, require_private=False)
                    except images.PinError:
                        continue
                    for twin in candidate_names(entry.name):
                        try:
                            destination = images._verify_existing(new, twin, digest, missing_ok=True)
                            if destination is None or not same_version(
                                destination, os.stat(twin, dir_fd=new, follow_symlinks=False)
                            ):
                                continue
                        except (images.PinError, FileNotFoundError):
                            continue
                        if backup is None:
                            backup = open_dir(stack, released, True)
                        move_to_released(old, backup, released, entry.name, verified, check_store)
                        break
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
    if operation == "check-source":
        try:
            info = os.stat(args[0])
        except FileNotFoundError:
            print("Clipboard files: Source does not exist.", file=sys.stderr)
            return 3
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Source is not a regular file.")
        if not os.access(args[0], os.R_OK):
            raise PermissionError(errno.EACCES, os.strerror(errno.EACCES), args[0])
        print("ok")
        return 0
    if operation == "check-saved-image" and not images.CONTENT_NAME.fullmatch(args[0]):
        raise ValueError("Invalid private image name.")
    home = os.environ["HOME"]
    data = os.path.join(home, ".local/share/io.github.idr4n.clipboard-plus")
    state = os.path.join(home, ".local/state/omarchy")
    old_file = os.path.join(state, OLD_STORE)
    old_images = os.path.join(state, OLD_IMAGES)
    released = os.path.join(state, RELEASED)
    if operation in ("read-conflict", "remove-conflict") and not CONFLICT.fullmatch(args[0]):
        raise ValueError("Invalid saved-items conflict name.")
    if operation == "restore-images":
        if args and (args[0] != "--prune" or len(args) != 2 or not FINGERPRINT.fullmatch(args[1])):
            raise ValueError("Expected restore-images [--prune STORE_FINGERPRINT].")
        names = read_image_names()
    if operation == "read-old-pins":
        return read(old_file, 0)
    if operation == "read-pins":
        legacy = legacy_state(old_file)
    create = operation in ("write-pins", "pin-image", "migrate-image") or (operation == "restore-images" and names)
    directory = images._open_directory(data, create)
    if directory is None:
        if operation == "read-pins":
            print("absent", legacy)
            return 3
        if operation == "restore-images":
            if args:
                with contextlib.ExitStack() as stack:
                    guard = prune_guard(None, os.path.join(data, STORE), args[1])
                    prune_safely(recovery_source(stack, released)(), names, guard)
            print("ok")
            return 0
        if operation == "check-saved-image":
            return 3
        if operation == "remove-conflict" or (operation == "unpin-image" and args[1] == "absent"):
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
            header = " ".join([str(legacy), *conflict_names(directory)])
            return read(path, header, private=True)
        if operation == "check-saved-image":
            with contextlib.ExitStack() as stack:
                image_dir = open_dir(stack, dest)
                if image_dir is None:
                    return 3
                try:
                    source = os.open(args[0], READ_FLAGS, dir_fd=image_dir)
                except FileNotFoundError:
                    return 3
                stack.callback(os.close, source)
                check_store_file(os.fstat(source), private=True)
        elif operation == "read-conflict":
            return read(os.path.join(root, args[0]), 0, private=True)
        elif operation == "write-pins":
            write(directory, args[0])
        elif operation == "remove-conflict":
            fcntl.flock(directory, fcntl.LOCK_EX)
            copy_path = os.path.join(root, args[0])
            try:
                require_current(copy_path, args[1])
            except Changed:
                if current(copy_path) != "absent":
                    raise
            else:
                try:
                    require_current(path, args[2])
                except Changed:
                    return 5
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(args[0], dir_fd=directory)
                    os.fsync(directory)
        elif operation == "restore-images":
            fcntl.flock(directory, fcntl.LOCK_EX)
            guard = prune_guard(directory, path, args[1]) if args else None
            restore_images(dest, released, old_images, names, guard)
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
            release_image(dest, released, os.path.basename(args[0]), check_store)
        elif operation == "migrate-image":
            migrate_image(old_images, dest, args[0])
        elif operation == "retire-old-store":
            fcntl.flock(directory, fcntl.LOCK_EX)
            retire(old_file, old_images, dest, released, path, *args)
        else:
            raise ValueError("Unknown store operation.")
    finally:
        os.close(directory)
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
