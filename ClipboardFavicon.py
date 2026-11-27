#!/usr/bin/env python3

"""Fetch one site's favicon for Clipboard Plus and keep it in a private cache.

Clipboard.qml runs this helper with the system Python (`-I -S -B`) and the fixed
argument `fetch`. The normalized host arrives on standard input; clipboard text
never reaches argv. It prints exactly one JSON line:

    {"status": "ok", "file": "<basename>"}   a PNG inside the cache directory
    {"status": "none"}                        definitive: no usable favicon
    {"status": "retry"}                       transient: network, DNS, TLS, timeout

Only `GET https://<host>/favicon.ico` on port 443 is ever sent: never the copied
path, query, or fragment, and never cleartext. Every resolved address must be
global unicast, and the connection goes to a validated address directly, so there
is no second lookup to rebind. Redirects are followed manually and re-checked in
full. Only PNG files are stored: a validated PNG as-is, or a frame taken from a
strictly parsed ICO. The cache lives in `$XDG_CACHE_HOME/clipboard-plus/favicons`
(else `$HOME/.cache/...`), is reached only through directory descriptors, and a
fresh cache entry answers without touching the network.

See "Slice 3 — link favicons" in docs/clipboard-layout-pins/spec.md.
"""

import hashlib
import http.client
import ipaddress
import json
import os
import re
import signal
import socket
import ssl
import stat
import struct
import sys
import threading
import time
import urllib.parse
import zlib

DEADLINE_SECONDS = 3.0
# A hard stop inside the helper in case a read outlives the deadline; Clipboard.qml
# kills the helper at 5 seconds as the final backstop.
BACKSTOP_SECONDS = 4
HTTPS_PORT = 443
MAX_BODY = 256 * 1024
MAX_REDIRECTS = 2
MAX_LOCATION = 2048
REDIRECT_STATUSES = frozenset((301, 302, 303, 307, 308))
RETRY_STATUSES = frozenset((408, 429))
MAX_INPUT = 512
MAX_HOST_LENGTH = 253
USER_AGENT = "Mozilla/5.0"
CHUNK_SIZE = 64 * 1024

MAX_PNG_SIDE = 512
MAX_ICO_ENTRIES = 16
MAX_BMP_SIDE = 256
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

SUCCESS_TTL = 30 * 86400
NONE_TTL = 86400
RETRY_TTL = 600
# Tolerated clock skew before a record written "in the future" is ignored.
FUTURE_SKEW = 300
MAX_HOSTS = 500
MAX_CACHE_BYTES = 10 * 1024 * 1024
MAX_RECORD_BYTES = 4096
# A temporary file this old belongs to a helper that died; an unreferenced image
# this old is not one a concurrent helper is about to reference.
STALE_TEMP_SECONDS = 600
ORPHAN_GRACE_SECONDS = 60
PRIVATE_FILE = 0o600
PRIVATE_DIRECTORY = 0o700
CACHE_PATH = ("clipboard-plus", "favicons")

LABEL = re.compile(r"\A(?!-)[a-z0-9-]{1,63}(?<!-)\Z")
TOP_LEVEL = re.compile(r"\A(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})\Z")
# Special-use and private-network suffixes; `.home.arpa` is covered by `arpa`.
SPECIAL_SUFFIXES = frozenset((
    "localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp",
    "private", "arpa", "onion", "test", "example", "invalid"))
RECORD_NAME = re.compile(r"\A[0-9a-f]{64}\.json\Z")
IMAGE_NAME = re.compile(r"\A[0-9a-f]{64}-[0-9a-f]{16}\.png\Z")
TEMP_NAME = re.compile(r"\A\.tmp-[0-9]+-[0-9a-f]{16}\Z")
LOCATION_CHARACTERS = re.compile(r"\A[\x21-\x7e]+\Z")

NAT64 = (ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("64:ff9b:1::/48"))
SIX_TO_FOUR = ipaddress.ip_network("2002::/16")
TEREDO = ipaddress.ip_network("2001::/32")
CGNAT = ipaddress.ip_network("100.64.0.0/10")


class Definitive(Exception):
    """No usable favicon: a refused host or address, a 404/410, or not an image."""


class Transient(Exception):
    """Network, DNS, TLS, or timeout failure worth retrying later."""


class Backstop(BaseException):
    """Raised by SIGALRM; a BaseException so no ordinary handler can swallow it."""


class CacheError(Exception):
    """The cache directory is unusable; nothing is fetched without a place to keep it."""


def _report(message):
    sys.stderr.write("Clipboard favicon: %s\n" % message)


def _close(fd):
    try:
        os.close(fd)
    except OSError:
        pass


# --- Hosts and addresses ---------------------------------------------------------

def normalize_host(value):
    """Return VALUE as an eligible lowercase ASCII DNS name, or None.

    Clipboard.qml applies the same rules (ClipboardHistory.faviconHostName) before it
    ever queues a request; this re-check also covers every redirect target.
    """
    if not isinstance(value, str) or not value or len(value) > MAX_HOST_LENGTH + 1:
        return None
    # Check ASCII before lowercasing: Unicode case mapping turns some non-ASCII
    # characters (the Kelvin sign, for one) into ASCII letters.
    if not value.isascii():
        return None
    host = value[:-1] if value.endswith(".") else value
    host = host.lower()
    if not host or len(host) > MAX_HOST_LENGTH:
        return None
    labels = host.split(".")
    if len(labels) < 2 or not all(LABEL.match(label) for label in labels):
        return None
    if not TOP_LEVEL.match(labels[-1]) or labels[-1] in SPECIAL_SUFFIXES:
        return None
    return host


def address_allowed(text):
    """True only for a strictly global unicast address."""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    if address.version == 6:
        if address.scope_id:
            return False
        mapped = address.ipv4_mapped
        if mapped is not None:
            address = mapped
        elif (any(address in network for network in NAT64) or address in SIX_TO_FOUR
              or address in TEREDO or address.is_site_local):
            return False
    if address.version == 4 and address in CGNAT:
        return False
    return (address.is_global and not address.is_multicast and not address.is_private
            and not address.is_loopback and not address.is_link_local
            and not address.is_reserved and not address.is_unspecified)


def lookup(host):
    """Resolve HOST to address strings. Runs in a worker thread; tests replace it.

    The rooted name (`host.`) is queried so resolv.conf search domains can never
    expand it into a local name; Host, SNI, and the cache keep the bare host.
    """
    results = socket.getaddrinfo((host + ".").encode("ascii"), HTTPS_PORT, socket.AF_UNSPEC,
                                 socket.SOCK_STREAM, socket.IPPROTO_TCP)
    addresses = []
    for family, _, _, _, sockaddr in results:
        if family not in (socket.AF_INET, socket.AF_INET6):
            # An address family this helper cannot validate fails the whole host.
            addresses.append("unsupported")
            continue
        address = sockaddr[0]
        if family == socket.AF_INET6 and sockaddr[3]:
            address = "%s%%%d" % (address, sockaddr[3])
        addresses.append(address)
    return addresses


class Deadline:
    def __init__(self, seconds):
        self.end = time.monotonic() + seconds

    def remaining(self):
        left = self.end - time.monotonic()
        if left <= 0:
            raise Transient("deadline reached")
        return left


def resolve(host, deadline):
    """Every address HOST resolves to, refused if any one is not global unicast.

    DNS runs in a daemon thread that is abandoned at the deadline; getaddrinfo itself
    cannot be interrupted.
    """
    outcome = {}
    done = threading.Event()

    def worker():
        try:
            outcome["addresses"] = lookup(host)
        except Exception as error:  # Reported to the waiting thread, never raised here.
            outcome["error"] = error
        done.set()

    threading.Thread(target=worker, name="favicon-dns", daemon=True).start()
    if not done.wait(deadline.remaining()):
        raise Transient("DNS lookup timed out")
    if "error" in outcome:
        raise Transient("DNS lookup failed")
    addresses = []
    for address in outcome.get("addresses") or ():
        if address not in addresses:
            addresses.append(address)
    if not addresses:
        raise Transient("DNS returned no addresses")
    for address in addresses:
        if not address_allowed(address):
            raise Definitive("refused address")
    return addresses


# --- HTTPS -----------------------------------------------------------------------

def tls_context():
    """System CAs, hostname checking, TLS 1.2 or newer. Tests replace this."""
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def connect(host, addresses, deadline):
    """A TLS socket to the first validated address that answers."""
    for address in addresses:
        family = socket.AF_INET6 if ":" in address else socket.AF_INET
        raw = socket.socket(family, socket.SOCK_STREAM | socket.SOCK_CLOEXEC)
        try:
            raw.settimeout(deadline.remaining())
            raw.connect((address, HTTPS_PORT))
            raw.settimeout(deadline.remaining())
            secure = tls_context().wrap_socket(raw, server_hostname=host,
                                               do_handshake_on_connect=False)
        except (OSError, ValueError):
            raw.close()
            continue
        except BaseException:
            raw.close()
            raise
        try:
            secure.settimeout(deadline.remaining())
            secure.do_handshake()
            return secure
        except (OSError, ValueError):
            secure.close()
        except BaseException:
            secure.close()
            raise
    raise Transient("could not connect")


class PinnedConnection(http.client.HTTPConnection):
    """http.client over an already connected TLS socket; it never reconnects."""

    def __init__(self, host, secure, timeout):
        super().__init__(host, HTTPS_PORT, timeout=timeout)
        self.sock = secure

    def connect(self):
        raise OSError("the pinned connection is closed")

    def close(self):
        # http.client closes its socket as soon as a response says Connection:
        # close; the caller owns the TLS socket and still sets per-read timeouts.
        self.sock = None
        super().close()


def redirect_target(host, path, location):
    """The (host, path) a Location header names, or Definitive if it is refused."""
    if location is None or len(location) > MAX_LOCATION or not LOCATION_CHARACTERS.match(location):
        raise Definitive("refused redirect location")
    target = urllib.parse.urljoin("https://%s%s" % (host, path), location)
    parts = urllib.parse.urlsplit(target)
    if parts.scheme != "https" or "@" in parts.netloc:
        raise Definitive("refused redirect scheme or user information")
    try:
        port = parts.port
    except ValueError:
        raise Definitive("refused redirect port") from None
    if port not in (None, 443):
        raise Definitive("refused redirect port")
    next_host = normalize_host(parts.hostname or "")
    if next_host is None:
        raise Definitive("refused redirect host")
    next_path = parts.path or "/"
    if not next_path.startswith("/"):
        raise Definitive("refused redirect path")
    if parts.query:
        next_path += "?" + parts.query
    return next_host, next_path


def _headers(response, name):
    return response.headers.get_all(name) or []


def request(host, path, deadline):
    """One GET over a fresh, pinned connection: ("redirect", location) or ("ok", body)."""
    addresses = resolve(host, deadline)
    secure = connect(host, addresses, deadline)
    connection = response = None
    try:
        try:
            connection = PinnedConnection(host, secure, deadline.remaining())
            # Host is explicit: the connection's own default would add a port.
            connection.putrequest("GET", path, skip_host=True, skip_accept_encoding=True)
            connection.putheader("Host", host)
            connection.putheader("User-Agent", USER_AGENT)
            connection.putheader("Accept", "image/png,image/x-icon,image/*;q=0.8")
            connection.putheader("Accept-Encoding", "identity")
            connection.putheader("Connection", "close")
            secure.settimeout(deadline.remaining())
            connection.endheaders()
            secure.settimeout(deadline.remaining())
            response = connection.getresponse()
            deadline.remaining()
            status = response.status
            if status in REDIRECT_STATUSES:
                locations = _headers(response, "Location")
                if len(locations) != 1:
                    raise Definitive("redirect without exactly one location")
                return "redirect", locations[0]
            if 500 <= status < 600 or status in RETRY_STATUSES:
                raise Transient("HTTP %d" % status)
            # 404 and 410 above all, but every other answer than 200 is definitive too.
            if status != 200:
                raise Definitive("HTTP %d" % status)
            for encoding in _headers(response, "Content-Encoding"):
                if encoding.strip().lower() not in ("", "identity"):
                    raise Definitive("encoded body")
            lengths = _headers(response, "Content-Length")
            for length in lengths:
                if not length.strip().isdigit() or int(length) > MAX_BODY:
                    raise Definitive("body too large")
            body = bytearray()
            while True:
                secure.settimeout(deadline.remaining())
                # read1 returns after one socket read, so each chunk is bounded by
                # the remaining time; read(n) would keep reading a trickle.
                chunk = response.read1(min(CHUNK_SIZE, MAX_BODY + 1 - len(body)))
                if not chunk:
                    break
                body += chunk
                if len(body) > MAX_BODY:
                    raise Definitive("body too large")
            return "ok", bytes(body)
        except (OSError, http.client.HTTPException, ValueError):
            raise Transient("HTTP exchange failed") from None
    finally:
        if response is not None:
            response.close()
        if connection is not None:
            connection.close()
        secure.close()


def fetch_favicon(host, deadline):
    """The validated PNG for HOST; Definitive or Transient otherwise."""
    path = "/favicon.ico"
    for _ in range(MAX_REDIRECTS + 1):
        kind, value = request(host, path, deadline)
        if kind == "ok":
            image = favicon_png(value)
            if image is None:
                raise Definitive("not a usable image")
            return image
        host, path = redirect_target(host, path, value)
    raise Definitive("too many redirects")


# --- Images ----------------------------------------------------------------------

def png_size(data):
    """(width, height) when DATA starts like a PNG within the size limits, else None."""
    if len(data) < 33 or data[:8] != PNG_SIGNATURE:
        return None
    length, kind = struct.unpack(">I4s", data[8:16])
    if length != 13 or kind != b"IHDR":
        return None
    if zlib.crc32(data[12:29]) & 0xffffffff != struct.unpack(">I", data[29:33])[0]:
        return None
    width, height = struct.unpack(">II", data[16:24])
    if not 1 <= width <= MAX_PNG_SIDE or not 1 <= height <= MAX_PNG_SIDE:
        return None
    return width, height


def _png_chunk(kind, data):
    return (struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff))


def encode_png(width, height, rgba):
    """An 8-bit RGBA PNG from top-down RGBA rows."""
    stride = width * 4
    raw = b"".join(b"\0" + rgba[row * stride:(row + 1) * stride] for row in range(height))
    return (PNG_SIGNATURE
            + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + _png_chunk(b"IDAT", zlib.compress(raw, 9))
            + _png_chunk(b"IEND", b""))


def bmp_header(frame):
    """(side, bits, palette, color_start, mask_start) of a supported ICO bitmap, else None.

    Accepts 24/32-bit true colour and 1/4/8-bit paletted frames (many sites still
    serve 16- or 256-colour icons). Only the header and palette are read here, so
    choosing among frames costs nothing; PALETTE is packed R, G, B bytes.
    """
    if len(frame) < 40:
        return None
    (header, width, height, planes, bits, compression, _, _, _, used,
     _) = struct.unpack("<IiiHHIIiiII", frame[:40])
    if header != 40 or planes != 1 or bits not in (1, 4, 8, 24, 32) or compression != 0:
        return None
    # An ICO bitmap's height covers the XOR image and the AND mask together.
    if not 1 <= width <= MAX_BMP_SIDE or height != 2 * width:
        return None
    side = width
    palette = None
    color_start = 40
    if bits <= 8:
        entries = used if used else 1 << bits
        if entries > 1 << bits:
            return None
        color_start = 40 + 4 * entries
        if len(frame) < color_start:
            return None
        # Palette entries are B, G, R, reserved.
        packed = bytearray(3 * entries)
        quads = frame[40:color_start]
        packed[0::3] = quads[2::4]
        packed[1::3] = quads[1::4]
        packed[2::3] = quads[0::4]
        palette = bytes(packed)
    elif used != 0:
        return None
    color_stride = ((side * bits + 31) // 32) * 4
    mask_stride = ((side + 31) // 32) * 4
    mask_start = color_start + color_stride * side
    # Real encoders (GitHub's favicon, for one) pad frames past the AND mask, so
    # require at least the pixel rows and mask; the slice is already bounded by its
    # directory entry inside the body.
    if len(frame) < mask_start + mask_stride * side:
        return None
    return side, bits, palette, color_start, mask_start


def bmp_frame(frame):
    """(side, bits, rgba) for an uncompressed square ICO bitmap, else None.

    Everything is decoded here and re-encoded as PNG, so Qt never parses the
    bitmap itself.
    """
    parsed = bmp_header(frame)
    if parsed is None:
        return None
    side, bits, palette, color_start, mask_start = parsed
    color_stride = ((side * bits + 31) // 32) * 4
    mask_stride = ((side + 31) // 32) * 4
    entries = len(palette) // 3 if palette is not None else 0
    rgba = bytearray(side * side * 4)
    # Rows are stored bottom-up.
    for row in range(side):
        source = color_start + (side - 1 - row) * color_stride
        line = frame[source:source + color_stride]
        out = bytearray(side * 4)
        if palette is None:
            pixel_bytes = bits // 8
            pixels = line[:side * pixel_bytes]
            # True colour is B, G, R(, A).
            out[0::4] = pixels[2::pixel_bytes]
            out[1::4] = pixels[1::pixel_bytes]
            out[2::4] = pixels[0::pixel_bytes]
            if bits == 32:
                out[3::4] = pixels[3::pixel_bytes]
        else:
            per_byte = 8 // bits
            low_mask = (1 << bits) - 1
            for column in range(side):
                byte = line[column // per_byte]
                shift = 8 - bits * (column % per_byte + 1)
                index = (byte >> shift) & low_mask
                if index >= entries:
                    return None
                out[column * 4:column * 4 + 3] = palette[3 * index:3 * index + 3]
        rgba[row * side * 4:(row + 1) * side * 4] = out
    if bits == 32 and any(rgba[3::4]):
        return side, bits, bytes(rgba)
    # No alpha channel (paletted, 24-bit, or 32-bit with all-zero alpha): the AND
    # mask decides, where a set bit is transparent.
    for row in range(side):
        start = mask_start + (side - 1 - row) * mask_stride
        mask = frame[start:start + mask_stride]
        base = row * side * 4 + 3
        for column in range(side):
            transparent = (mask[column >> 3] >> (7 - (column & 7))) & 1
            rgba[base + column * 4] = 0 if transparent else 255
    return side, bits, bytes(rgba)


def ico_png(data):
    """The PNG for the best frame of a strictly parsed ICO, else None.

    Directory entries must lie inside the body after the directory and must not
    overlap, so no frame is ever parsed twice. Headers are checked first; only the
    best candidate is decoded, falling back to the next one only if it fails.
    """
    if len(data) < 6:
        return None
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    if reserved != 0 or kind != 1 or not 1 <= count <= MAX_ICO_ENTRIES:
        return None
    table_end = 6 + 16 * count
    if len(data) < table_end:
        return None
    ranges = []
    for entry in range(count):
        size, offset = struct.unpack("<II", data[6 + 16 * entry + 8:6 + 16 * entry + 16])
        if size == 0 or offset < table_end or offset + size > len(data):
            return None
        ranges.append((offset, size))
    ranges.sort()
    for (offset, size), (next_offset, _) in zip(ranges, ranges[1:]):
        if offset + size > next_offset:
            return None
    pngs, bitmaps = [], []
    for offset, size in ranges:
        frame = data[offset:offset + size]
        if frame[:8] == PNG_SIGNATURE:
            dimensions = png_size(frame)
            if dimensions:
                pngs.append((dimensions[0] * dimensions[1], offset, frame))
        else:
            parsed = bmp_header(frame)
            if parsed:
                bitmaps.append((parsed[0], parsed[1], offset, frame))
    if pngs:
        return max(pngs, key=lambda item: (item[0], -item[1]))[2]
    bitmaps.sort(key=lambda item: (item[0], item[1], -item[2]), reverse=True)
    for _, _, _, frame in bitmaps:
        bitmap = bmp_frame(frame)
        if bitmap is not None:
            side, _, rgba = bitmap
            return encode_png(side, side, rgba)
    return None


def favicon_png(body):
    """The PNG to store for a response body, or None: only PNG and ICO are accepted."""
    if body[:8] == PNG_SIGNATURE:
        image = body if png_size(body) else None
    elif body[:4] == b"\0\0\1\0":
        image = ico_png(body)
    else:
        image = None
    if image is None or len(image) > MAX_BODY or png_size(image) is None:
        return None
    return image


# --- Cache -----------------------------------------------------------------------

def cache_base():
    """$XDG_CACHE_HOME when absolute, else $HOME/.cache; mirrors faviconDirectory in QML."""
    base = os.environ.get("XDG_CACHE_HOME", "")
    if not base.startswith("/"):
        home = os.environ.get("HOME", "")
        if not home.startswith("/"):
            raise CacheError("HOME is not an absolute path.")
        base = home.rstrip("/") + "/.cache"
    base = base.rstrip("/")
    if (not base or any(ord(character) < 32 or ord(character) == 127 for character in base)
            or "//" in base or "/./" in base + "/" or "/../" in base + "/"):
        raise CacheError("The cache directory path is not canonical.")
    return base


def open_cache():
    """A descriptor for the private favicon directory, created when missing."""
    base = cache_base()
    try:
        os.makedirs(base, PRIVATE_DIRECTORY, exist_ok=True)
        fd = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    except OSError as error:
        raise CacheError("Unable to open the cache directory: %s." % (error.strerror or error)) from None
    for name in CACHE_PATH:
        try:
            try:
                os.mkdir(name, PRIVATE_DIRECTORY, dir_fd=fd)
            except FileExistsError:
                pass
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC,
                            dir_fd=fd)
        except OSError as error:
            raise CacheError("Unable to open the favicon cache: %s." % (error.strerror or error)) from None
        finally:
            _close(fd)
        fd = child
        try:
            info = os.fstat(fd)
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
                raise CacheError("The favicon cache is not a directory of this user.")
            # The owner is this user, so only this user could have widened the mode.
            if stat.S_IMODE(info.st_mode) != PRIVATE_DIRECTORY:
                os.fchmod(fd, PRIVATE_DIRECTORY)
        except BaseException:
            _close(fd)
            raise
    return fd


def read_private(directory_fd, name, limit):
    """The bytes of NAME when it is this user's private, singly linked regular file."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC,
                     dir_fd=directory_fd)
    except OSError:
        return None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) != PRIVATE_FILE or info.st_nlink != 1
                or info.st_size > limit):
            return None
        data = bytearray()
        while len(data) <= limit:
            chunk = os.read(fd, limit + 1 - len(data))
            if not chunk:
                break
            data += chunk
        return bytes(data) if len(data) <= limit else None
    except OSError:
        return None
    finally:
        _close(fd)


def write_private(directory_fd, name, data):
    """Atomically replace NAME with DATA as a private file."""
    temporary = ".tmp-%d-%s" % (os.getpid(), os.urandom(8).hex())
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                 PRIVATE_FILE, dir_fd=directory_fd)
    try:
        try:
            os.fchmod(fd, PRIVATE_FILE)
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                if not written:
                    raise OSError("the filesystem accepted no data")
                view = view[written:]
            os.fsync(fd)
        finally:
            _close(fd)
        os.rename(temporary, name, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
    except BaseException:
        try:
            os.unlink(temporary, dir_fd=directory_fd)
        except OSError:
            pass
        raise


def host_key(host):
    return hashlib.sha256(host.encode("ascii")).hexdigest()


def image_name(host, png):
    return "%s-%s.png" % (host_key(host), hashlib.sha256(png).hexdigest()[:16])


def parse_record(data):
    """A cache record's fields, or None when anything is out of shape."""
    try:
        record = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("version") != 1:
        return None
    status, fetched = record.get("status"), record.get("fetchedAt")
    if status not in ("ok", "none", "retry") or isinstance(fetched, bool) or not isinstance(fetched, (int, float)):
        return None
    if not isinstance(record.get("host"), str):
        return None
    if status == "ok":
        if not isinstance(record.get("file"), str) or not IMAGE_NAME.match(record["file"]):
            return None
    elif "file" in record:
        return None
    return record


def valid_cached_image(directory_fd, host, name):
    if not name.startswith(host_key(host) + "-"):
        return False
    png = read_private(directory_fd, name, MAX_BODY)
    return png is not None and png_size(png) is not None and image_name(host, png) == name


def cached_result(directory_fd, host, now):
    """The fresh cached answer for HOST, or None when it must be fetched."""
    data = read_private(directory_fd, host_key(host) + ".json", MAX_RECORD_BYTES)
    record = parse_record(data) if data is not None else None
    if record is None or record["host"] != host:
        return None
    age = now - record["fetchedAt"]
    ttl = {"ok": SUCCESS_TTL, "none": NONE_TTL, "retry": RETRY_TTL}[record["status"]]
    if age < -FUTURE_SKEW or age >= ttl:
        return None
    if record["status"] == "ok":
        if not valid_cached_image(directory_fd, host, record["file"]):
            return None
        return {"status": "ok", "file": record["file"]}
    return {"status": record["status"]}


def store(directory_fd, host, status, png, now):
    """Record the answer for HOST (and its image), then prune. Returns the result."""
    record = {"version": 1, "host": host, "status": status, "fetchedAt": int(now)}
    if status == "ok":
        name = image_name(host, png)
        if not valid_cached_image(directory_fd, host, name):
            write_private(directory_fd, name, png)
        record["file"] = name
    write_private(directory_fd, host_key(host) + ".json",
                  json.dumps(record, sort_keys=True).encode("ascii"))
    prune(directory_fd, now)
    if status == "ok":
        return {"status": "ok", "file": record["file"]}
    return {"status": status}


def _unlink(directory_fd, name):
    try:
        os.unlink(name, dir_fd=directory_fd)
    except OSError:
        pass


def prune(directory_fd, now):
    """Keep at most MAX_HOSTS records and MAX_CACHE_BYTES, newest fetchedAt first.

    Images of records evicted here go at once unless a kept record shares them;
    only images with no record at all get a grace period (a concurrent helper may be
    about to reference one).
    """
    # List through a descriptor opened now: on Btrfs a directory descriptor's
    # listing ends at the entries that existed when it was opened, so the one held
    # since run() began would miss the record and image store() just renamed in.
    listing_fd = os.open(".", os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=directory_fd)
    try:
        names = os.listdir(listing_fd)
    finally:
        _close(listing_fd)
    records, images = [], {}
    for name in names:
        try:
            info = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        except OSError:
            continue
        # Only this user's regular files with this helper's own names are ever removed.
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            continue
        if RECORD_NAME.match(name):
            data = read_private(directory_fd, name, MAX_RECORD_BYTES)
            record = parse_record(data) if data is not None else None
            if record is None or host_key(record["host"]) + ".json" != name:
                _unlink(directory_fd, name)
                continue
            records.append((record["fetchedAt"], name, info.st_size, record.get("file")))
        elif IMAGE_NAME.match(name):
            images[name] = info
        elif TEMP_NAME.match(name) and now - info.st_mtime > STALE_TEMP_SECONDS:
            _unlink(directory_fd, name)
    records.sort(key=lambda item: (item[0], item[1]), reverse=True)
    kept_images, evicted_images, total = set(), set(), 0
    for index, (_, name, size, image) in enumerate(records):
        if image is not None and image in images:
            size += images[image].st_size
        if index >= MAX_HOSTS or total + size > MAX_CACHE_BYTES:
            _unlink(directory_fd, name)
            if image is not None:
                evicted_images.add(image)
            continue
        total += size
        if image is not None:
            kept_images.add(image)
    for name, info in images.items():
        if name in kept_images:
            continue
        if name in evicted_images or now - info.st_mtime > ORPHAN_GRACE_SECONDS:
            _unlink(directory_fd, name)


# --- Entry point -----------------------------------------------------------------

def run(host, now=None):
    """The result for an already normalized HOST, from the cache or the network."""
    deadline = Deadline(DEADLINE_SECONDS)
    directory_fd = open_cache()
    try:
        moment = time.time() if now is None else now
        cached = cached_result(directory_fd, host, moment)
        if cached is not None:
            return cached
        png = None
        try:
            png = fetch_favicon(host, deadline)
            status = "ok"
        except Definitive:
            status = "none"
        except Transient:
            status = "retry"
        return store(directory_fd, host, status, png, time.time() if now is None else now)
    finally:
        _close(directory_fd)


def read_host(stream):
    """The host line from standard input, normalized, or None."""
    raw = stream.read(MAX_INPUT + 1)
    if isinstance(raw, str):
        raw = raw.encode("utf-8", "surrogateescape")
    if len(raw) > MAX_INPUT:
        return None
    if raw.endswith(b"\n"):
        raw = raw[:-1]
    if b"\n" in raw or b"\r" in raw:
        return None
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        return None
    return normalize_host(text)


def _backstop(signum, frame):
    raise Backstop()


def main(arguments, stdin=None, stdout=None):
    stdin = stdin if stdin is not None else sys.stdin.buffer
    stdout = stdout if stdout is not None else sys.stdout
    if list(arguments) != ["fetch"]:
        _report("Expected fetch, with the host on standard input.")
        return 2
    previous = signal.signal(signal.SIGALRM, _backstop)
    signal.alarm(BACKSTOP_SECONDS)
    status = 0
    try:
        try:
            host = read_host(stdin)
            result = {"status": "none"} if host is None else run(host)
        except Backstop:
            result = {"status": "retry"}
        except CacheError as error:
            _report(str(error))
            result, status = {"status": "retry"}, 1
        except OSError as error:
            _report("Unable to update the favicon cache: %s." % (error.strerror or error))
            result, status = {"status": "retry"}, 1
        finally:
            signal.alarm(0)
    except Backstop:
        # The alarm fired while the answer was being prepared; it is still owed.
        result = {"status": "retry"}
    finally:
        signal.signal(signal.SIGALRM, previous)
    stdout.write(json.dumps(result) + "\n")
    stdout.flush()
    return status


if __name__ == "__main__":
    code = main(sys.argv[1:])
    sys.stderr.flush()
    # An abandoned DNS thread must not hold the process open.
    os._exit(code)
