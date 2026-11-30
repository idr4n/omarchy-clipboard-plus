#!/usr/bin/env python3

"""Create and remove Clipboard Plus's private pinned-image copies through descriptors.

`ClipboardFiles.sh pin-image` and `unpin-image` invoke this helper with the
pinned-image directory the worker derives from HOME. The directory is opened once
with O_NOFOLLOW and checked by descriptor (owned by this user, mode 700); every
later step is relative to that descriptor, so a renamed or substituted pathname
cannot redirect it.

Pinning stages the copy in an anonymous O_TMPFILE inode, names it by the SHA-256
of the staged bytes, and publishes it with one linkat. An existing name is reused
only when it is a private (600), singly linked regular file of this user with the
same bytes; anything else is refused and never replaced. Unpinning removes only a
content-named regular file of this user directly inside the directory.
"""

import errno
import hashlib
import os
import re
import stat
import sys

CHUNK_SIZE = 1 << 20
PRIVATE_FILE = 0o600
PRIVATE_DIRECTORY = 0o700
SUFFIXES = frozenset(("png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"))
CONTENT_NAME = re.compile(r"\A[0-9a-f]{64}\.(?:png|jpg|jpeg|webp|gif|bmp|tif|tiff)\Z")
STAGING_UNSUPPORTED = frozenset((errno.EOPNOTSUPP, errno.ENOSYS, errno.EISDIR, errno.EPERM))
# Directory durability is advisory: some filesystems cannot sync a directory.
DIRECTORY_SYNC_UNSUPPORTED = frozenset((errno.EINVAL, errno.EOPNOTSUPP, errno.ENOSYS))


class PinError(Exception):
    """A failure already described in the worker's own diagnostic wording."""


class ContentMismatch(PinError):
    """The staged bytes have a different digest from their expected name."""


def _report(message):
    sys.stderr.write("Clipboard files: %s\n" % message)


def _failure(message, error):
    detail = error.strerror or errno.errorcode.get(error.errno, "unknown error")
    return PinError("%s: %s." % (message, detail))


def _close(fd):
    try:
        os.close(fd)
    except OSError:
        pass


def _sync_directory(directory_fd):
    try:
        os.fsync(directory_fd)
    except OSError as error:
        if error.errno not in DIRECTORY_SYNC_UNSUPPORTED:
            raise _failure("Unable to flush the pinned-image directory", error) from None


def _open_directory(path, create):
    """Return a descriptor for the private pinned-image directory, or None if absent."""
    parent, name = os.path.split(path)
    if not os.path.isabs(path) or not name or name in (".", ".."):
        raise PinError("The pinned-image directory must be an absolute path naming a directory.")
    try:
        if create:
            os.makedirs(parent, PRIVATE_DIRECTORY, exist_ok=True)
        parent_fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    except FileNotFoundError:
        if create:
            raise PinError("Unable to create the pinned-image directory.") from None
        return None
    except OSError as error:
        raise _failure("Unable to access the state directory", error) from None
    try:
        if create:
            try:
                os.mkdir(name, PRIVATE_DIRECTORY, dir_fd=parent_fd)
            except FileExistsError:
                pass
        try:
            directory_fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC,
                                   dir_fd=parent_fd)
        except FileNotFoundError:
            if create:
                raise PinError("Unable to create the pinned-image directory.") from None
            return None
        except OSError as error:
            if error.errno in (errno.ELOOP, errno.ENOTDIR):
                raise PinError("The pinned-image directory is not a directory.") from None
            raise _failure("Unable to open the pinned-image directory", error) from None
    finally:
        _close(parent_fd)
    try:
        info = os.fstat(directory_fd)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
            raise PinError("The pinned-image directory is not a directory of this user.")
        if stat.S_IMODE(info.st_mode) != PRIVATE_DIRECTORY:
            os.fchmod(directory_fd, PRIVATE_DIRECTORY)
    except BaseException:
        _close(directory_fd)
        raise
    return directory_fd


def _read_chunks(fd, message):
    buffer = bytearray(CHUNK_SIZE)
    window = memoryview(buffer)
    while True:
        try:
            filled = os.readv(fd, (window,))
        except OSError as error:
            raise _failure(message, error) from None
        if not filled:
            return
        yield window[:filled]


def _write_all(fd, data):
    written = 0
    while written < len(data):
        try:
            count = os.write(fd, data[written:])
        except OSError as error:
            raise _failure("Unable to copy the source image", error) from None
        if not count:
            raise PinError("Unable to copy the source image: the filesystem accepted no data.")
        written += count


def _verify_existing(directory_fd, name, digest, require_private=True, missing_ok=False):
    """Verify owned regular-file bytes. A reusable destination must also be private and singly linked."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC,
                     dir_fd=directory_fd)
    except FileNotFoundError:
        if missing_ok:
            return None
        raise PinError("The pinned image is missing.") from None
    except OSError:
        raise PinError("A different file already uses the pinned image name.") from None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or (require_private and (stat.S_IMODE(info.st_mode) != PRIVATE_FILE or info.st_nlink != 1))):
            raise PinError("A different file already uses the pinned image name.")
        existing = hashlib.sha256()
        for chunk in _read_chunks(fd, "Unable to read the existing pinned image"):
            existing.update(chunk)
        verified = os.fstat(fd)
        if existing.hexdigest() != digest or verified.st_ctime_ns != info.st_ctime_ns:
            raise PinError("A different file already uses the pinned image name.")
        return verified
    finally:
        _close(fd)


def pin(directory, source, suffix, expected_name=None):
    """Copy SOURCE into DIRECTORY as SHA256.SUFFIX and return (path, created)."""
    if suffix not in SUFFIXES:
        raise PinError("Unsupported image suffix.")
    descriptors = []
    try:
        # O_NONBLOCK keeps a fifo or device from blocking; only regular files are copied.
        try:
            source_fd = os.open(source, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK | os.O_CLOEXEC)
        except OSError as error:
            raise _failure("Unable to read the source image", error) from None
        descriptors.append(source_fd)
        if not stat.S_ISREG(os.fstat(source_fd).st_mode):
            raise PinError("Source is not a readable regular file.")
        directory_fd = _open_directory(directory, True)
        descriptors.append(directory_fd)
        try:
            staging_fd = os.open(".", os.O_RDWR | os.O_TMPFILE | os.O_CLOEXEC, PRIVATE_FILE,
                                 dir_fd=directory_fd)
        except OSError as error:
            if error.errno in STAGING_UNSUPPORTED:
                raise _failure("Unable to stage the pinned image; this filesystem does not "
                               "support anonymous temporary files", error) from None
            raise _failure("Unable to stage the pinned image", error) from None
        descriptors.append(staging_fd)
        # Hash exactly the staged bytes, so the name always matches the content.
        digest = hashlib.sha256()
        for chunk in _read_chunks(source_fd, "Unable to read the source image"):
            digest.update(chunk)
            _write_all(staging_fd, chunk)
        os.fchmod(staging_fd, PRIVATE_FILE)
        try:
            os.fsync(staging_fd)
        except OSError as error:
            raise _failure("Unable to flush the pinned image", error) from None
        name = "%s.%s" % (digest.hexdigest(), suffix)
        if expected_name is not None and name != expected_name:
            raise ContentMismatch("The pinned image does not match its content name.")
        created = True
        try:
            # The kernel refuses an existing name; nothing is ever replaced.
            os.link("/proc/self/fd/%d" % staging_fd, name, dst_dir_fd=directory_fd,
                    follow_symlinks=True)
        except FileExistsError:
            created = False
            _verify_existing(directory_fd, name, digest.hexdigest())
        except OSError as error:
            raise _failure("Unable to publish the pinned image", error) from None
        _sync_directory(directory_fd)
        return os.path.join(directory, name), created
    finally:
        for fd in descriptors:
            _close(fd)


def unpin(directory, path, before_unlink=None):
    """Remove PATH when it is a content-named regular file of this user inside DIRECTORY."""
    name = os.path.basename(path)
    if os.path.dirname(path) != directory or not CONTENT_NAME.match(name):
        raise PinError("Refusing to remove a file outside the pinned-image directory.")
    directory_fd = _open_directory(directory, False)
    if directory_fd is None:
        return
    try:
        _unpin_at(directory_fd, name, before_unlink=before_unlink)
    finally:
        _close(directory_fd)


def _unpin_at(directory_fd, name, verified=None, before_unlink=None):
    try:
        info = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
    except FileNotFoundError:
        return
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
        raise PinError("Refusing to remove something that is not a regular file of this user.")
    if verified is not None and (not os.path.samestat(info, verified) or info.st_ctime_ns != verified.st_ctime_ns):
        return
    if before_unlink:
        before_unlink()
    try:
        os.unlink(name, dir_fd=directory_fd)
    except FileNotFoundError:
        return
    except OSError as error:
        raise _failure("Unable to remove the pinned image", error) from None
    _sync_directory(directory_fd)


def main(arguments):
    try:
        if len(arguments) == 4 and arguments[0] == "pin":
            path, _ = pin(*arguments[1:])
            print(path)
        elif len(arguments) == 3 and arguments[0] == "unpin":
            unpin(arguments[1], arguments[2])
        else:
            _report("Expected pin DIRECTORY SOURCE SUFFIX or unpin DIRECTORY PATH.")
            return 1
    except PinError as error:
        _report(str(error))
        return 1
    except OSError as error:
        _report("Unable to update pinned images: %s." % (error.strerror or error))
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    # Status 1 means this helper already wrote its own diagnostic.
    sys.exit(main(sys.argv[1:]))
