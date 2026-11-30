"""Conflict and image recovery regressions. All worker paths belong to temporary homes."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
import ClipboardStore as store

DATA = Path(".local/share/io.github.idr4n.clipboard-plus")
STATE = Path(".local/state/omarchy")
IMAGE = b"private image fixture\0"
DIGEST = hashlib.sha256(IMAGE).hexdigest()
NAME = DIGEST + ".png"
CONFLICT = "saved-items.sync-conflict-20261129-120000-ABC2DEF.json"
EMPTY = b'{"version":2,"pinned":[],"items":[],"lists":[]}'


def put(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    path.chmod(0o600)


def image_store(image):
    item = {"id": "ipicture", "savedAt": "2026-11-29T10:00:00Z",
            "entry": {"type": "image", "mime": "image/jpeg", "path": str(image)}}
    return json.dumps({"version": 2, "items": [item], "pinned": ["ipicture"], "lists": []}).encode()


class StoreTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="clipboard-store-")
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name) / "local"
        self.data = self.home / DATA
        self.main = self.data / store.STORE
        self.image = self.data / "images" / NAME
        self.old = self.home / STATE / store.OLD_IMAGES
        self.released = self.home / STATE / store.RELEASED
        put(self.main, EMPTY)

    def worker(self, *args, home=None, data=b"", status=0):
        result = subprocess.run(["bash", REPO / "ClipboardFiles.sh", *args], input=data,
                                capture_output=True, timeout=5,
                                env={**os.environ, "HOME": str(home or self.home)})
        self.assertEqual(result.returncode, status, (args, result.stderr))
        if status == 0:
            self.assertEqual(result.stderr, b"")
        return result.stdout

    def restore(self, *names, prune=False, token=None, status=0):
        token = token or store.current(self.main)
        return self.worker("restore-images", *(["--prune", token] if prune else []),
                           data="\n".join(names).encode(), status=status)

    def expired(self, payload=b"expired release"):
        path = self.released / (hashlib.sha256(payload).hexdigest() + ".png")
        put(path, payload)
        stamp = time.time() - 31 * 86400
        os.utime(path, (stamp, stamp))
        return path

    def release(self):
        self.assertEqual(self.worker("unpin-image", self.image, store.current(self.main)), b"ok\n")

    def test_conflict_listing(self):
        def name(n):
            return f"saved-items.sync-conflict-20261130-1200{n:02d}-ABC2DEF.json"
        names = [name(i) for i in range(4, 28)]
        for leaf in reversed(names):
            put(self.data / leaf, EMPTY)
        (self.data / name(0)).symlink_to(self.main)
        os.mkfifo(self.data / name(1))
        (self.data / name(2)).mkdir()
        for leaf in (name(3).lower(), name(3) + ".tmp", name(3).replace("ABC2DEF", "ABCD"),
                     name(3).replace("120003", "120.03"), name(3).replace("ABC2DEF", "ABC1DEF")):
            put(self.data / leaf, EMPTY)
        for status in (0, 3):
            if status == 3:
                self.main.unlink()
            report, payload = self.worker("read-pins", status=status).split(b"\n", 1)
            self.assertEqual(report.decode().split(), [store.current(self.main), "0", *names[:20]])
            self.assertEqual(payload, EMPTY if status == 0 else b"")

    def test_foreign_conflict(self):
        path = self.data / CONFLICT
        put(path, EMPTY)
        fd = os.open(self.data, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        # No chown or special privileges needed to exercise the UID comparison.
        other = os.getuid() + 1
        with mock.patch.object(os, "getuid", return_value=other):
            self.assertEqual(store.conflict_names(fd), [])
            with self.assertRaises(ValueError):
                store.read(path, 0, private=True)
            with self.assertRaises(ValueError):
                store.require_current(path, store.current(path))

    def test_conflict_validation_and_removal(self):
        path = self.data / CONFLICT
        put(path, EMPTY)
        main_token = store.current(self.main)
        for bad in ("../" + CONFLICT, CONFLICT + "\n", "saved-items.json", CONFLICT.lower()):
            self.worker("read-conflict", bad, status=1)
            self.worker("remove-conflict", bad, store.current(path), main_token, status=1)
        report, payload = self.worker("read-conflict", CONFLICT).split(b"\n", 1)
        token = store.current(path)
        self.assertEqual((report, payload), ((token + " 0").encode(), EMPTY))
        put(path, b"changed")
        self.worker("remove-conflict", CONFLICT, token, main_token, status=4)
        self.assertEqual(path.read_bytes(), b"changed")
        token = store.current(path)
        put(self.main, image_store(self.image))
        self.worker("remove-conflict", CONFLICT, token, main_token, status=5)
        self.assertEqual(path.read_bytes(), b"changed")
        main_token = store.current(self.main)
        self.assertEqual(self.worker("remove-conflict", CONFLICT, token, main_token), b"ok\n")
        self.assertFalse(path.exists())
        self.assertEqual(self.worker("remove-conflict", CONFLICT, token, main_token), b"ok\n")
        self.worker("read-conflict", CONFLICT, status=3)
        path.symlink_to(self.main)
        self.worker("read-conflict", CONFLICT, status=1)
        self.worker("remove-conflict", CONFLICT, store.current(path), main_token, status=1)
        self.assertTrue(path.is_symlink())
        path.unlink()
        os.mkfifo(path)
        self.worker("read-conflict", CONFLICT, status=1)

    def test_conflict_read_bounds(self):
        path = self.data / CONFLICT
        put(path, b"\xff")
        self.worker("read-conflict", CONFLICT, status=1)
        with path.open("wb") as oversized:
            oversized.truncate(store.MAX_BYTES + 100)
        payload = self.worker("read-conflict", CONFLICT).split(b"\n", 1)[1]
        self.assertEqual(len(payload), store.MAX_BYTES + 1)

    def test_release_and_expiry(self):
        put(self.image, IMAGE)
        inode = self.image.stat().st_ino
        expired = time.time() - 31 * 86400
        old = self.released / (DIGEST + ".gif")
        recent = self.released / (hashlib.sha256(b"recent").hexdigest() + ".bmp")
        odd = self.released / "keep.txt"
        for path, stamp in ((self.image, expired), (old, expired), (odd, expired),
                            (recent, time.time() - 29 * 86400)):
            if path != self.image:
                put(path, IMAGE)
            os.utime(path, (stamp, stamp))
        self.release()
        backup = self.released / NAME
        self.assertFalse(self.image.exists())
        self.assertEqual(backup.stat().st_ino, inode)
        self.assertGreater(backup.stat().st_mtime, time.time() - 10)
        self.assertEqual(stat.S_IMODE(self.released.stat().st_mode), 0o700)
        self.assertTrue(old.exists(), "release does not know which digests are referenced")
        self.assertTrue(odd.exists() and recent.exists())
        os.utime(backup, (expired, expired))
        self.assertEqual(self.restore(prune=True), b"ok\n")
        self.assertFalse(backup.exists())
        self.assertFalse(old.exists())
        self.assertTrue(odd.exists() and recent.exists())

    def test_first_open_after_expiry_restores_remote_repin(self):
        target = self.image.with_suffix(".jpg")
        backup = self.released / NAME
        put(backup, IMAGE)
        now = time.time()
        os.utime(backup, (now - 31 * 86400,) * 2)
        put(self.main, image_store(target))
        os.utime(self.main, (now - 2 * 86400,) * 2)  # Re-pinned on day 29.
        self.assertEqual(self.restore(target.name, prune=True), b"ok\n")
        self.assertEqual(target.read_bytes(), IMAGE)
        self.assertEqual(backup.read_bytes(), IMAGE)

    def test_same_name_release_must_match(self):
        put(self.image, IMAGE)
        backup = self.released / NAME
        put(backup, b"different")
        self.worker("unpin-image", self.image, store.current(self.main), status=1)
        self.assertEqual((self.image.read_bytes(), backup.read_bytes()), (IMAGE, b"different"))
        put(backup, IMAGE)
        inode = backup.stat().st_ino
        self.release()
        self.assertEqual(backup.stat().st_ino, inode)
        self.assertFalse(self.image.exists())

    def test_store_replaced_while_verifying_release(self):
        put(self.image, IMAGE)
        token = store.current(self.main)
        verify = store.images._verify_existing

        def sync_during_verify(*args, **kwargs):
            result = verify(*args, **kwargs)
            put(self.main, image_store(self.image))
            return result

        with mock.patch.dict(os.environ, HOME=str(self.home)), mock.patch.object(
            store.images, "_verify_existing", side_effect=sync_during_verify
        ):
            with self.assertRaises(store.Changed):
                store.main("unpin-image", [str(self.image), token])
        self.assertEqual(self.image.read_bytes(), IMAGE)
        self.assertFalse((self.released / NAME).exists())

    def test_cross_device_release(self):
        # Link only the fixture's state ancestor. The recovery directory stays
        # a private real directory, on a different Linux mount from images/.
        with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="clipboard-release-") as state:
            self.assertNotEqual(self.data.stat().st_dev, os.stat(state).st_dev)
            (self.home / ".local/state").symlink_to(state)
            put(self.image, IMAGE)
            self.release()
            self.assertEqual((self.released / NAME).read_bytes(), IMAGE)
            self.assertFalse(self.image.exists())

    def test_remote_repin_after_release(self):
        peer = self.home.parent / "peer"
        peer_image = peer / DATA / "images" / NAME
        put(self.image, IMAGE)
        put(peer_image, self.image.read_bytes())
        self.release()
        # The peer still has the old image when its user re-pins it.
        result = self.worker("pin-image", peer_image, "png", home=peer)
        self.assertEqual(result.splitlines()[0], b"reused")
        # A shared store uses the same absolute home path on both real machines.
        self.worker("write-pins", "absent", home=peer, data=image_store(self.image))
        shutil.copyfile(peer / DATA / store.STORE, self.main)
        peer_image.unlink()  # release deletion finally reaches the peer
        payload = self.worker("read-pins").split(b"\n", 1)[1]
        name = Path(json.loads(payload)["items"][0]["entry"]["path"]).name
        self.assertEqual(self.restore(name), b"ok\n")
        self.assertEqual(self.image.read_bytes(), IMAGE)

    def test_legacy_jpeg_for_referenced_jpg(self):
        target = self.image.with_suffix(".jpg")
        legacy = self.old / (DIGEST + ".jpeg")
        old_store = self.home / STATE / store.OLD_STORE
        put(legacy, IMAGE)
        put(old_store, image_store(legacy))
        put(self.main, image_store(target))
        self.worker("migrate-image", target.name)
        self.worker("retire-old-store", store.current(old_store), store.current(self.main))
        self.assertEqual(self.restore(target.name), b"ok\n")
        self.assertEqual(target.read_bytes(), IMAGE)
        self.assertFalse(legacy.exists(), "retirement should recognize the .jpg twin")

    def test_loss_before_retirement(self):
        legacy = self.old / NAME
        old_store = self.home / STATE / store.OLD_STORE
        put(legacy, IMAGE)
        put(old_store, image_store(legacy))
        self.worker("migrate-image", NAME)
        put(self.main, image_store(self.image))
        token = self.worker("read-pins").split(b" ", 1)[0].decode()
        self.image.unlink()
        self.worker("retire-old-store", store.current(old_store), token)
        self.assertEqual(legacy.read_bytes(), IMAGE)
        self.worker("read-pins")
        self.assertEqual(self.restore(NAME), b"ok\n")
        self.assertEqual(self.image.read_bytes(), IMAGE)

    def test_twin_vanishes_during_retirement(self):
        legacy = self.old / (DIGEST + ".jpeg")
        target = self.image.with_suffix(".jpg")
        old_store = self.home / STATE / store.OLD_STORE
        put(legacy, IMAGE)
        os.utime(legacy, (time.time() - 40 * 86400,) * 2)
        put(old_store, image_store(legacy))
        put(self.main, image_store(target))
        put(target, IMAGE)
        twin = target.stat()
        same_version = store.same_version

        def delete_verified_twin(left, right):
            matches = same_version(left, right)
            if matches and os.path.samestat(twin, right):
                target.unlink()
            return matches

        with mock.patch.dict(os.environ, HOME=str(self.home)), mock.patch.object(
            store, "same_version", side_effect=delete_verified_twin
        ):
            store.main("retire-old-store", [store.current(old_store), store.current(self.main)])
        self.assertFalse(target.exists() or legacy.exists())
        backup = self.released / legacy.name
        self.assertEqual(backup.read_bytes(), IMAGE)
        self.assertGreater(backup.stat().st_mtime, time.time() - 10)
        payload = self.worker("read-pins").split(b"\n", 1)[1]
        name = Path(json.loads(payload)["items"][0]["entry"]["path"]).name
        self.assertEqual(self.restore(name, prune=True), b"ok\n")
        self.assertEqual(target.read_bytes(), IMAGE)

    def test_restore_digest_fallback_and_collision(self):
        backup = self.released / (DIGEST + ".tiff")
        put(backup, b"incorrect")
        self.assertEqual(self.restore(NAME), (NAME + "\nok\n").encode())
        self.assertFalse(self.image.exists())
        put(self.old / (DIGEST + ".jpg"), IMAGE)
        self.assertEqual(self.restore(NAME), b"ok\n")
        self.assertEqual(self.image.read_bytes(), IMAGE)
        put(self.image, b"keep")
        self.restore(NAME)
        self.assertEqual(self.image.read_bytes(), b"keep")
        self.image.unlink()
        self.image.symlink_to(backup)
        self.assertEqual(self.restore(NAME), ("!" + NAME + "\nok\n").encode())
        self.worker("check", self.image, status=1)
        self.assertEqual(backup.read_bytes(), b"incorrect")

    def test_check_absence_and_errors(self):
        self.worker("check", self.image, status=3)  # missing images directory
        put(self.image, IMAGE)
        self.image.unlink()
        self.worker("check", self.image, status=3)
        self.image.mkdir()
        self.worker("check", self.image, status=1)
        self.worker("check", self.home / "stock.png", status=3)

    def test_restore_refuses_unsafe_directories_and_names(self):
        put(self.image, IMAGE)
        self.released.parent.mkdir(parents=True)
        self.released.symlink_to(self.image.parent)
        self.assertEqual(self.restore(NAME, prune=True), b"ok\n")
        self.worker("unpin-image", self.image, store.current(self.main), status=1)
        self.assertEqual(self.image.read_bytes(), IMAGE)
        self.released.unlink()
        for bad in ("../" + NAME, NAME + "\r\n", (NAME + "\n") * 1001, "a" * 70001):
            self.worker("restore-images", data=bad.encode(), status=1)
        for args in (["--prune"], ["--prune", "stale"], ["--prune", "absent", "x"], ["absent"]):
            self.worker("restore-images", *args, data=NAME.encode(), status=1)

    def test_unusable_source_does_not_block_others(self):
        # Each source opens on its own; one that is unsafe or missing is skipped.
        target = self.home / "elsewhere"
        put(target / NAME, IMAGE)
        stale = self.expired()
        os.rename(stale, target / stale.name)
        self.released.rmdir()
        for unusable in ("symlink", "file", "missing"):
            with self.subTest(released=unusable):
                if unusable == "symlink":
                    self.released.symlink_to(target)
                elif unusable == "file":
                    put(self.released, IMAGE)
                self.assertEqual(self.restore(NAME, prune=True), (NAME + "\nok\n").encode())
                put(self.old / ("%s.jpg" % DIGEST), IMAGE)
                self.assertEqual(self.restore(NAME, prune=True), b"ok\n")
                self.assertEqual(self.image.read_bytes(), IMAGE)
                self.assertTrue((target / stale.name).exists(), "a symlinked folder is never pruned")
                self.image.unlink()
                shutil.rmtree(self.old)
                if unusable != "missing":
                    self.released.unlink()
        # And the released folder still serves when the legacy folder is unusable.
        self.old.parent.mkdir(parents=True, exist_ok=True)
        self.old.symlink_to(target)
        put(self.released / NAME, IMAGE)
        self.assertEqual(self.restore(NAME), b"ok\n")
        self.assertEqual(self.image.read_bytes(), IMAGE)

    def test_prune_stops_when_store_changed(self):
        # A peer store can arrive between read-pins and the prune that follows it.
        stale = self.expired()
        put(self.released / NAME, IMAGE)
        token = store.current(self.main)
        put(self.main, image_store(self.image.with_name(stale.name)))
        self.restore(NAME, prune=True, token=token, status=4)
        self.assertTrue(stale.exists())
        self.assertEqual(self.image.read_bytes(), IMAGE, "restores before the prune stay")
        self.assertEqual(self.restore(stale.name, prune=True), b"ok\n")
        self.assertTrue(stale.exists(), "the newer store references it")

    def test_prune_rechecks_store_before_each_unlink(self):
        first, second = self.expired(b"first"), self.expired(b"second")
        token = store.current(self.main)
        unpin = store.images._unpin_at
        removed = []

        def peer_arrives(*args, **kwargs):
            unpin(*args, **kwargs)
            removed.append(args[1])
            put(self.main, image_store(self.data / "images" / "late.png"))

        stdin = mock.Mock(buffer=__import__("io").BytesIO(b""))
        with mock.patch.dict(os.environ, HOME=str(self.home)), mock.patch.object(
            store.images, "_unpin_at", side_effect=peer_arrives
        ), mock.patch.object(sys, "stdin", stdin):
            with self.assertRaises(store.Changed):
                store.main("restore-images", ["--prune", token])
        self.assertEqual(len(removed), 1)
        self.assertEqual(sorted(p.exists() for p in (first, second)), [False, True])

    def test_no_prune_while_conflict_copy_remains(self):
        stale = self.expired()
        conflict = self.data / CONFLICT
        put(conflict, image_store(self.image.with_name(stale.name)))
        self.assertEqual(self.restore(prune=True), b"ok\n")
        self.assertTrue(stale.exists())
        conflict.unlink()
        self.assertEqual(self.restore(prune=True), b"ok\n")
        self.assertFalse(stale.exists())

    def test_conflict_arriving_after_open_or_between_unlinks_stops_prune(self):
        # On Btrfs a directory descriptor lists only the entries that existed when it
        # was opened, which tmpfs does not reproduce. /var/tmp is disk-backed by
        # convention; CLIPBOARD_PLUS_TEST_DISK_DIR overrides it.
        disk = tempfile.TemporaryDirectory(
            prefix="clipboard-store-", dir=os.environ.get("CLIPBOARD_PLUS_TEST_DISK_DIR") or "/var/tmp")
        self.addCleanup(disk.cleanup)
        scratch = Path(disk.name)
        stamp = time.time() - 31 * 86400

        def stage_case(label):
            home = scratch / label
            data = home / DATA
            main = data / store.STORE
            released = home / STATE / store.RELEASED
            put(main, EMPTY)
            items = []
            for payload in (b"expired-a", b"expired-b"):
                path = released / (hashlib.sha256(payload).hexdigest() + ".png")
                put(path, payload)
                os.utime(path, (stamp, stamp))
                items.append(path)
            return home, data, store.current(main), items

        with self.subTest(when="after_open"):
            home, data, token, items = stage_case("after-open")
            prune_safely = store.prune_safely

            def conflict_before_prune(*args):
                put(data / CONFLICT, EMPTY)
                return prune_safely(*args)

            stdin = mock.Mock(buffer=io.BytesIO(b""))
            with mock.patch.dict(os.environ, HOME=str(home)), mock.patch.object(
                store, "prune_safely", side_effect=conflict_before_prune
            ), mock.patch.object(sys, "stdin", stdin):
                self.assertEqual(store.main("restore-images", ["--prune", token]), 0)
            self.assertEqual([p.exists() for p in items], [True, True])

        with self.subTest(when="between_unlinks"):
            home, data, token, items = stage_case("between-unlinks")
            unpin = store.images._unpin_at
            unlinked = []

            def conflict_between_unlinks(*args, **kwargs):
                unpin(*args, **kwargs)
                unlinked.append(args[1])
                if len(unlinked) == 1:
                    put(data / CONFLICT, EMPTY)

            stdin = mock.Mock(buffer=io.BytesIO(b""))
            with mock.patch.dict(os.environ, HOME=str(home)), mock.patch.object(
                store.images, "_unpin_at", side_effect=conflict_between_unlinks
            ), mock.patch.object(sys, "stdin", stdin):
                self.assertEqual(store.main("restore-images", ["--prune", token]), 0)
            self.assertEqual(len(unlinked), 1)
            self.assertEqual(sorted(p.exists() for p in items), [False, True])


if __name__ == "__main__":
    unittest.main()
