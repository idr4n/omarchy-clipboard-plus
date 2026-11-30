#!/usr/bin/env python3

"""Descriptor-level regressions for the pinned-image helper ClipboardFiles.sh invokes.

These cover what the shell suite cannot reach: descriptor leaks, a pinned-image
directory renamed or replaced in the middle of an operation, refusal of every
conflicting name, and failures midway through staging.
"""

import errno
import hashlib
import importlib.util
import os
import shutil
import signal
import stat
import sys
import tempfile

sys.dont_write_bytecode = True

REPOSITORY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_specification = importlib.util.spec_from_file_location(
    "clipboard_pins", os.path.join(REPOSITORY, "ClipboardPins.py"))
helper = importlib.util.module_from_spec(_specification)
_specification.loader.exec_module(helper)

# Neither empty nor a multiple of the helper's chunk size.
PAYLOAD = b"pinned image\0\xff" * 1531
OTHER = b"a different image\n"
DIGEST = hashlib.sha256(PAYLOAD).hexdigest()
NAME = DIGEST + ".png"
SCRATCH = tempfile.mkdtemp(prefix="clipboard-plus-pins-tests.")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def descriptors():
    return set(os.listdir("/proc/self/fd"))


def new_source(label, data=PAYLOAD):
    path = os.path.join(SCRATCH, "source-%s.png" % label)
    with open(path, "wb") as handle:
        handle.write(data)
    os.chmod(path, 0o400)
    return path


def new_state(label):
    """A fresh state directory; the pinned-image directory inside it does not exist yet."""
    state = os.path.join(SCRATCH, "state-%s" % label)
    os.mkdir(state, 0o700)
    return state, os.path.join(state, "clipboard-plus-pins")


def contents(path):
    with open(path, "rb") as handle:
        return handle.read()


def write_file(path, data, mode=0o600):
    with open(path, "wb") as handle:
        handle.write(data)
    os.chmod(path, mode)


def refuse(call, *arguments):
    before = descriptors()
    try:
        call(*arguments)
    except helper.PinError:
        require(descriptors() == before, "A refused operation leaked a descriptor.")
        return
    raise AssertionError("%s was not refused for %r." % (call.__name__, arguments))


def fifo_blocked(number, frame):
    raise AssertionError("A fifo source blocked pinning instead of being rejected.")


try:
    # Baseline: a private directory and one private, content-named copy; no leaks.
    source = new_source("baseline")
    _, directory = new_state("baseline")
    before = descriptors()
    published, created = helper.pin(directory, source, "png")
    require(created, "A new copy was reported as reused.")
    require(descriptors() == before, "A successful pin leaked a descriptor.")
    require(published == os.path.join(directory, NAME), "The copy is not named by its content.")
    require(os.listdir(directory) == [NAME], "Pinning left an extra name behind.")
    require(contents(published) == PAYLOAD, "The pinned copy lost bytes.")
    require(stat.S_IMODE(os.stat(published).st_mode) == 0o600, "The pinned copy is not private.")
    require(stat.S_IMODE(os.stat(directory).st_mode) == 0o700, "The pinned-image directory is not private.")

    # Pinning the same bytes again reuses this user's private copy.
    require(helper.pin(directory, source, "png") == (published, False), "An identical private copy was not reused.")
    require(os.listdir(directory) == [NAME], "Re-pinning created another file.")

    # Conflicts: a name already used by anything else is refused and left untouched.
    for label, prepare in [
        ("different-bytes", lambda path: write_file(path, OTHER)),
        ("shared-mode", lambda path: write_file(path, PAYLOAD, 0o644)),
        ("hard-linked", lambda path: (write_file(path, PAYLOAD), os.link(path, path + ".alias"))),
        ("symlink", lambda path: os.symlink(new_source("symlink-target"), path)),
        ("directory", lambda path: os.mkdir(path)),
    ]:
        source = new_source(label)
        _, directory = new_state(label)
        os.mkdir(directory, 0o700)
        occupied = os.path.join(directory, NAME)
        prepare(occupied)
        snapshot = sorted(os.listdir(directory))
        refuse(helper.pin, directory, source, "png")
        require(sorted(os.listdir(directory)) == snapshot, "A refused pin (%s) changed the directory." % label)
        if label == "different-bytes":
            require(contents(occupied) == OTHER, "A refused pin replaced a different file.")
        if label == "symlink":
            require(os.path.islink(occupied), "A refused pin replaced a symlink.")

    # A directory renamed and replaced between opening and publication: the copy
    # lands in the directory that was opened, and the replacement is untouched.
    source = new_source("moved")
    _, directory = new_state("moved")
    moved = directory + "-original"
    real_fsync = os.fsync

    def moving_fsync(fd):
        os.fsync = real_fsync
        os.rename(directory, moved)
        os.mkdir(directory, 0o700)
        write_file(os.path.join(directory, "keep"), OTHER)
        return real_fsync(fd)

    os.fsync = moving_fsync
    try:
        helper.pin(directory, source, "png")
    finally:
        os.fsync = real_fsync
    require(contents(os.path.join(moved, NAME)) == PAYLOAD, "Publication left the opened directory.")
    require(os.listdir(directory) == ["keep"], "Publication touched the replacement directory.")

    # Unpinning through a replaced directory removes only from the opened one.
    target = os.path.join(directory, NAME)
    write_file(target, PAYLOAD)
    shutil.rmtree(moved)
    real_stat = os.stat

    def replacing_stat(path, *arguments, **keywords):
        if keywords.get("dir_fd") is not None and path == NAME:
            os.stat = real_stat
            os.rename(directory, moved)
            os.mkdir(directory, 0o700)
            write_file(os.path.join(directory, NAME), OTHER)
        return real_stat(path, *arguments, **keywords)

    os.stat = replacing_stat
    try:
        helper.unpin(directory, target)
    finally:
        os.stat = real_stat
    require(os.listdir(moved) == ["keep"], "Unpinning did not remove the copy from the opened directory.")
    require(contents(os.path.join(directory, NAME)) == OTHER, "Unpinning removed a file from the replacement.")

    # A symlinked pinned-image directory is refused, and nothing appears at its target.
    source = new_source("symlinked-directory")
    state, directory = new_state("symlinked-directory")
    elsewhere = os.path.join(SCRATCH, "elsewhere")
    os.mkdir(elsewhere, 0o700)
    os.symlink(elsewhere, directory)
    refuse(helper.pin, directory, source, "png")
    refuse(helper.unpin, directory, os.path.join(directory, NAME))
    require(os.listdir(elsewhere) == [], "Pinning wrote through a symlinked directory.")

    # A widened directory of this user is narrowed back to 700.
    source = new_source("widened")
    _, directory = new_state("widened")
    os.mkdir(directory, 0o755)
    helper.pin(directory, source, "png")
    require(stat.S_IMODE(os.stat(directory).st_mode) == 0o700, "A widened directory was not narrowed.")

    # Directory names that are not a single new component, and bad arguments.
    source = new_source("names")
    state, _ = new_state("names")
    for rejected in (state + "/.", state + "/..", state + "/", "relative/pins", ""):
        refuse(helper.pin, rejected, source, "png")
    _, directory = new_state("suffix")
    refuse(helper.pin, directory, source, "exe")
    require(not os.path.exists(directory), "An unsupported suffix created the directory.")

    # A failure midway through staging publishes nothing and leaks nothing.
    source = new_source("failed-transfer")
    _, directory = new_state("failed-transfer")
    real_write = os.write

    def failing_write(fd, data):
        os.write = real_write
        real_write(fd, data[:64])
        raise OSError(errno.EIO, os.strerror(errno.EIO))

    os.write = failing_write
    try:
        refuse(helper.pin, directory, source, "png")
    finally:
        os.write = real_write
    require(os.listdir(directory) == [], "A failed transfer left a partial or staging file.")

    # A fifo source is rejected on its descriptor instead of blocking.
    _, directory = new_state("fifo")
    fifo = os.path.join(SCRATCH, "source-fifo.png")
    os.mkfifo(fifo)
    previous = signal.signal(signal.SIGALRM, fifo_blocked)
    signal.alarm(5)
    try:
        refuse(helper.pin, directory, fifo, "png")
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)

    # Unpinning removes only content-named regular files directly inside the directory.
    source = new_source("unpin")
    _, directory = new_state("unpin")
    published, _ = helper.pin(directory, source, "png")
    for rejected in (os.path.join(directory, "notes.txt"), os.path.join(SCRATCH, NAME),
                     os.path.join(directory, "sub", NAME), directory + "/../" + NAME):
        refuse(helper.unpin, directory, rejected)
    require(os.path.exists(published), "A refused unpin removed the copy.")
    os.unlink(published)
    outside = new_source("unpin-outside")
    os.symlink(outside, published)
    refuse(helper.unpin, directory, published)
    require(os.path.islink(published) and contents(outside) == PAYLOAD, "Unpinning followed or removed a symlink.")
    os.unlink(published)
    before = descriptors()
    helper.unpin(directory, published)
    helper.unpin(os.path.join(SCRATCH, "missing-directory"), os.path.join(SCRATCH, "missing-directory", NAME))
    require(descriptors() == before, "Unpinning a missing file leaked a descriptor.")
    write_file(published, PAYLOAD)
    helper.unpin(directory, published)
    require(os.listdir(directory) == [], "Unpinning did not remove the copy.")
finally:
    shutil.rmtree(SCRATCH, ignore_errors=True)

print("Pinned-image helper descriptor regressions passed.")
