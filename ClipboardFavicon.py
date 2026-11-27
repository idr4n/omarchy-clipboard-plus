#!/usr/bin/env python3

"""Fetch one site's favicon for Clipboard Plus and keep it in a private cache.

Clipboard.qml runs this helper with the system Python (`-I -S -B`) and the fixed
argument `fetch`. The normalized host arrives on standard input; clipboard text
never reaches argv. It prints exactly one JSON line:

    {"status": "ok", "file": "<basename>", "tone": "<tone>"}
                                a PNG inside the cache directory; tone is "dark",
                                "light", or "" (see the Tone section)
    {"status": "none"}          definitive: no usable favicon
    {"status": "retry"}         transient: network, DNS, TLS, timeout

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


def fetch_image(host, deadline):
    """(png, pixels) for HOST, as favicon_image returns; Definitive or Transient otherwise."""
    path = "/favicon.ico"
    for _ in range(MAX_REDIRECTS + 1):
        kind, value = request(host, path, deadline)
        if kind == "ok":
            image = favicon_image(value)
            if image is None:
                raise Definitive("not a usable image")
            return image
        host, path = redirect_target(host, path, value)
    raise Definitive("too many redirects")


def fetch_favicon(host, deadline):
    """The validated PNG for HOST; Definitive or Transient otherwise."""
    return fetch_image(host, deadline)[0]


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


def ico_image(data):
    """(png, pixels) for the best frame of a strictly parsed ICO, else None.

    PIXELS is the (width, height, rgba) a bitmap frame was decoded to, so its tone
    needs no second decode; it is None for an embedded PNG frame.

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
        return max(pngs, key=lambda item: (item[0], -item[1]))[2], None
    bitmaps.sort(key=lambda item: (item[0], item[1], -item[2]), reverse=True)
    for _, _, _, frame in bitmaps:
        bitmap = bmp_frame(frame)
        if bitmap is not None:
            side, _, rgba = bitmap
            return encode_png(side, side, rgba), (side, side, rgba)
    return None


def ico_png(data):
    """The PNG for the best frame of a strictly parsed ICO, else None."""
    image = ico_image(data)
    return image[0] if image is not None else None


def favicon_image(body):
    """(png, pixels) to store for a response body, or None; see ico_image for PIXELS."""
    if body[:8] == PNG_SIGNATURE:
        image = (body, None) if png_size(body) else None
    elif body[:4] == b"\0\0\1\0":
        image = ico_image(body)
    else:
        image = None
    if image is None or len(image[0]) > MAX_BODY or png_size(image[0]) is None:
        return None
    return image


def favicon_png(body):
    """The PNG to store for a response body, or None: only PNG and ICO are accepted."""
    image = favicon_image(body)
    return image[0] if image is not None else None


# --- Tone ------------------------------------------------------------------------
#
# Favicons come in one variant per site, so a dark single-colour silhouette on
# transparency (GitHub's octocat) vanishes on a dark theme and a light one on a
# light theme. The helper classifies each stored icon once: "dark" or "light" for
# such a silhouette, "" for everything else (colourful icons, icons with their own
# opaque square, badges with a contrasting glyph). Clipboard.qml puts a "dark" or
# "light" icon on a contrasting disc only when the theme would hide it. Tone
# analysis never rejects or delays an icon: any failure, unsupported PNG feature,
# or exhausted budget gives "".

TONES = ("", "dark", "light")
TONE_BUDGET_SECONDS = 0.5
# Time kept back for the store, the prune, and the answer before the backstop.
TONE_MARGIN_SECONDS = 0.5
TONE_ROW_CHECK = 32
TONE_SAMPLES_PER_SIDE = 128

# (colour type) -> (channels, allowed bit depths)
PNG_FORMATS = {
    0: (1, (1, 2, 4, 8, 16)),
    2: (3, (8, 16)),
    3: (1, (1, 2, 4, 8)),
    4: (2, (8, 16)),
    6: (4, (8, 16)),
}
PNG_CHECKED_CHUNKS = frozenset((b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND"))


def _srgb_linear(value):
    channel = value / 255.0
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


LINEAR = tuple(_srgb_linear(value) for value in range(256))
# Sub-byte samples: each byte value -> its samples, most significant first.
_UNPACKED = {
    depth: tuple(bytes((byte >> (8 - depth * (index + 1))) & ((1 << depth) - 1)
                       for index in range(8 // depth)) for byte in range(256))
    for depth in (1, 2, 4)
}
# Sub-byte gray scaled to 0..255.
_GRAY_SCALE = {
    depth: bytes(min(255, value * (255 // ((1 << depth) - 1))) for value in range(256))
    for depth in (1, 2, 4)
}


def _add_rows(first, second, mask_low, mask_high, length):
    """FIRST + SECOND byte by byte, modulo 256, using arbitrary-precision ints."""
    x = int.from_bytes(first, "big")
    y = int.from_bytes(second, "big")
    return bytearray((((x & mask_low) + (y & mask_low)) ^ ((x ^ y) & mask_high)).to_bytes(length, "big"))


def _unfilter(kind, line, previous, bpp, mask_low, mask_high):
    """One reconstructed PNG row, or None for an unknown filter type.

    Sub, Average, and Paeth run lane by lane (one lane per byte of a pixel), so the
    left neighbour is a local variable rather than an index into the row.
    """
    length = len(line)
    if kind == 0:
        return bytearray(line)
    if kind == 2:
        return _add_rows(line, previous, mask_low, mask_high, length)
    if kind not in (1, 3, 4):
        return None
    current = bytearray(length)
    for lane in range(min(bpp, length)):
        out = bytearray()
        append = out.append
        a = 0
        if kind == 1:
            for x in line[lane::bpp]:
                a = (x + a) & 255
                append(a)
        elif kind == 3:
            for x, b in zip(line[lane::bpp], previous[lane::bpp]):
                a = (x + ((a + b) >> 1)) & 255
                append(a)
        else:
            # Paeth, branch-only; at the left edge a = c = 0, so the predictor is b.
            c = 0
            for x, b in zip(line[lane::bpp], previous[lane::bpp]):
                pa = b - c
                pb = a - c
                pc = pa + pb
                if pa < 0:
                    pa = -pa
                if pb < 0:
                    pb = -pb
                if pc < 0:
                    pc = -pc
                if pa <= pb and pa <= pc:
                    a = (x + a) & 255
                elif pb <= pc:
                    a = (x + b) & 255
                else:
                    a = (x + c) & 255
                append(a)
                c = b
        current[lane::bpp] = out
    return current


def _unpack(row, depth, width):
    """Native-depth sample values of a sub-byte row, padding bits dropped."""
    table = _UNPACKED[depth]
    return b"".join(table[byte] for byte in row)[:width]


def png_chunks(data):
    """(ihdr, palette, transparency, idat) of a strictly walked PNG, else None."""
    if png_size(data) is None:
        return None
    size = len(data)
    position = 8
    ihdr = palette = transparency = None
    idat = []
    # 0: before IDAT, 1: inside the IDAT run, 2: after it.
    phase = 0
    while position + 12 <= size:
        length, kind = struct.unpack(">I4s", data[position:position + 8])
        if length > size - position - 12:
            return None
        body = data[position + 8:position + 8 + length]
        if kind in PNG_CHECKED_CHUNKS:
            crc = struct.unpack(">I", data[position + 8 + length:position + 12 + length])[0]
            if zlib.crc32(kind + body) & 0xffffffff != crc:
                return None
        position += 12 + length
        if kind == b"IDAT":
            if phase == 2:
                return None
            phase = 1
            idat.append(body)
            continue
        if phase == 1:
            phase = 2
        if kind == b"IHDR":
            if ihdr is not None:
                return None
            ihdr = body
        elif kind == b"PLTE":
            if phase or palette is not None or transparency is not None:
                return None
            if not 3 <= length <= 768 or length % 3:
                return None
            palette = body
        elif kind == b"tRNS":
            if phase or transparency is not None:
                return None
            transparency = body
        elif kind == b"IEND":
            return (ihdr, palette, transparency, b"".join(idat)) if idat else None
        elif not kind[0] & 0x20:
            # An unknown critical chunk: the image cannot be read correctly.
            return None
    return None


def png_pixels(data, end):
    """(width, height, rgba) of a non-interlaced PNG, or None.

    Every PNG colour type and bit depth is read; 16-bit samples keep their high
    byte. END is a time.monotonic() value; past it, decoding gives up.
    """
    chunks = png_chunks(data)
    if chunks is None:
        return None
    ihdr, palette, transparency, idat = chunks
    width, height, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", ihdr)
    if compression != 0 or filtering != 0 or interlace != 0 or color not in PNG_FORMATS:
        return None
    channels, depths = PNG_FORMATS[color]
    if depth not in depths:
        return None
    color_key = None
    rgba_palette = None
    if color == 3:
        if palette is None:
            return None
        entries = len(palette) // 3
        if transparency is not None and len(transparency) > entries:
            return None
        alphas = (transparency or b"") + b"\xff" * (entries - len(transparency or b""))
        rgba_palette = [palette[3 * index:3 * index + 3] + alphas[index:index + 1] for index in range(entries)]
    elif transparency is not None:
        if color == 0 and len(transparency) == 2:
            color_key = struct.unpack(">H", transparency)
        elif color == 2 and len(transparency) == 6:
            color_key = struct.unpack(">HHH", transparency)
        else:
            return None
    if color == 0 and depth <= 8:
        # The colour key compares native-depth samples, before scaling.
        key_value = color_key[0] if color_key is not None else -1
        alpha_table = bytes(0 if value == key_value else 255 for value in range(256))

    bits_per_pixel = channels * depth
    row_bytes = (width * bits_per_pixel + 7) // 8
    expected = height * (row_bytes + 1)
    inflater = zlib.decompressobj()
    try:
        raw = inflater.decompress(idat, expected + 1)
    except zlib.error:
        return None
    if not inflater.eof or inflater.unconsumed_tail or len(raw) != expected:
        return None

    bpp = max(1, (bits_per_pixel + 7) // 8)
    mask_low = int.from_bytes(b"\x7f" * row_bytes, "big")
    mask_high = int.from_bytes(b"\x80" * row_bytes, "big")
    previous = bytearray(row_bytes)
    rgba = bytearray(width * height * 4)
    opaque = b"\xff" * width
    for row in range(height):
        if row % TONE_ROW_CHECK == 0 and time.monotonic() > end:
            return None
        start = row * (row_bytes + 1)
        current = _unfilter(raw[start], raw[start + 1:start + 1 + row_bytes], previous, bpp,
                            mask_low, mask_high)
        if current is None:
            return None
        previous = current
        out = bytearray(width * 4)
        if color == 6:
            out[:] = current if depth == 8 else current[0::2]
        elif color == 4:
            step = 2 if depth == 8 else 4
            gray = current[0::step]
            out[0::4] = gray
            out[1::4] = gray
            out[2::4] = gray
            out[3::4] = current[step // 2::step]
        elif color == 2:
            if depth == 8:
                red, green, blue = current[0::3], current[1::3], current[2::3]
            else:
                red, green, blue = current[0::6], current[2::6], current[4::6]
            out[0::4] = red
            out[1::4] = green
            out[2::4] = blue
            if color_key is None:
                out[3::4] = opaque
            elif depth == 8:
                out[3::4] = bytes(0 if pixel == color_key else 255 for pixel in zip(red, green, blue))
            else:
                samples = struct.unpack(">%dH" % (3 * width), bytes(current))
                out[3::4] = bytes(0 if samples[3 * x:3 * x + 3] == color_key else 255 for x in range(width))
        elif color == 0:
            if depth < 8:
                samples = _unpack(current, depth, width)
                gray = samples.translate(_GRAY_SCALE[depth])
                alpha = samples.translate(alpha_table)
            elif depth == 8:
                gray = bytes(current)
                alpha = gray.translate(alpha_table)
            else:
                gray = bytes(current[0::2])
                if color_key is None:
                    alpha = opaque
                else:
                    samples = struct.unpack(">%dH" % width, bytes(current))
                    alpha = bytes(0 if sample == color_key[0] else 255 for sample in samples)
            out[0::4] = gray
            out[1::4] = gray
            out[2::4] = gray
            out[3::4] = alpha
        else:
            indices = _unpack(current, depth, width) if depth < 8 else bytes(current)
            if max(indices) >= len(rgba_palette):
                return None
            out[:] = b"".join([rgba_palette[index] for index in indices])
        rgba[row * width * 4:(row + 1) * width * 4] = out
    return width, height, bytes(rgba)


def rgba_tone(width, height, rgba):
    """"dark", "light", or "" for top-down 8-bit RGBA pixels; see the Tone notes above."""
    alphas = rgba[3::4]
    # The outer edge, every pixel once.
    edge = bytearray(alphas[:width])
    if height > 1:
        edge += alphas[(height - 1) * width:height * width]
    if height > 2:
        edge += alphas[width:(height - 1) * width:width]
        if width > 1:
            edge += alphas[2 * width - 1:(height - 1) * width:width]
    border_transparent = sum(1 for value in edge if value < 128) / len(edge)

    # Real pixels on a stride grid: box downscaling would erase thin strokes.
    step_x = max(1, width // TONE_SAMPLES_PER_SIDE)
    step_y = max(1, height // TONE_SAMPLES_PER_SIDE)
    linear = LINEAR
    # Two alpha buckets: [count, alpha, luminance, bright, dark, vivid].
    primary = [0, 0.0, 0.0, 0.0, 0.0, 0.0]
    fallback = [0, 0.0, 0.0, 0.0, 0.0, 0.0]
    total = 0
    row_stride = width * 4
    for y in range(0, height, step_y):
        base = y * row_stride
        for at in range(base + 3, base + row_stride, 4 * step_x):
            total += 1
            alpha = rgba[at]
            if alpha < 32:
                continue
            bucket = primary if alpha >= 128 else fallback
            red, green, blue = linear[rgba[at - 3]], linear[rgba[at - 2]], linear[rgba[at - 1]]
            weight = alpha / 255.0
            luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
            high = red if red > green else green
            if blue > high:
                high = blue
            low = red if red < green else green
            if blue < low:
                low = blue
            bucket[0] += 1
            bucket[1] += weight
            bucket[2] += weight * luminance
            if luminance >= 0.25:
                bucket[3] += weight
            if luminance <= 0.20:
                bucket[4] += weight
            if high - low >= 0.50:
                bucket[5] += weight
    active = primary if primary[0] >= 0.01 * total else fallback
    _, alpha_sum, luminance_sum, bright, dark, vivid = active
    if alpha_sum <= 0:
        return ""
    coverage = alpha_sum / total
    if border_transparent < 0.05 and coverage >= 0.92:
        return ""
    if vivid / alpha_sum >= 0.08:
        return ""
    mean = luminance_sum / alpha_sum
    if mean <= 0.08 and bright / alpha_sum < 0.03:
        return "dark"
    if mean >= 0.60 and dark / alpha_sum < 0.03:
        return "light"
    return ""


def tone_end(deadline):
    """The monotonic time tone analysis must finish by, or None when there is none left."""
    now = time.monotonic()
    budget = TONE_BUDGET_SECONDS
    if deadline is not None:
        budget = min(budget, deadline.end - now - TONE_MARGIN_SECONDS)
    return now + budget if budget > 0 else None


def png_tone(png, deadline=None):
    """The tone of a stored PNG; "" on any failure. DEADLINE bounds the work."""
    try:
        end = tone_end(deadline)
        if end is None:
            return ""
        pixels = png_pixels(png, end)
        return rgba_tone(*pixels) if pixels is not None else ""
    except Exception:  # Fail open: an icon Qt can render is never lost to its tone.
        return ""


def image_tone(png, pixels, deadline=None):
    """The tone of a fetched image, reusing the pixels a bitmap frame was decoded to."""
    if pixels is None:
        return png_tone(png, deadline)
    try:
        if tone_end(deadline) is None:
            return ""
        return rgba_tone(*pixels)
    except Exception:  # Fail open, as in png_tone.
        return ""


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
    """A cache record's fields, or None when anything is out of shape.

    Version 2 adds `tone` to ok records. Version 1 records (no tone) still parse, so
    prune() keeps them; cached_result() upgrades an ok one when it is read.
    """
    try:
        record = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(record, dict):
        return None
    version = record.get("version")
    if type(version) is not int or version not in (1, 2):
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
    if version == 2 and status == "ok":
        if record.get("tone") not in TONES:
            return None
    elif "tone" in record:
        return None
    return record


def cached_image(directory_fd, host, name):
    """The bytes of HOST's cached image NAME when they still match it, else None."""
    if not name.startswith(host_key(host) + "-"):
        return None
    png = read_private(directory_fd, name, MAX_BODY)
    if png is None or png_size(png) is None or image_name(host, png) != name:
        return None
    return png


def valid_cached_image(directory_fd, host, name):
    return cached_image(directory_fd, host, name) is not None


def record_bytes(host, status, fetched, name=None, tone=None):
    record = {"version": 2, "host": host, "status": status, "fetchedAt": fetched}
    if status == "ok":
        record["file"] = name
        record["tone"] = tone
    return json.dumps(record, sort_keys=True).encode("ascii")


def cached_result(directory_fd, host, now, deadline=None):
    """The fresh cached answer for HOST, or None when it must be fetched.

    A version 1 ok record gets its tone from the stored image and is rewritten as
    version 2 with its original fetchedAt, without the network or a prune; if the
    rewrite fails the hit is still served. DEADLINE bounds that tone analysis.
    """
    data = read_private(directory_fd, host_key(host) + ".json", MAX_RECORD_BYTES)
    record = parse_record(data) if data is not None else None
    if record is None or record["host"] != host:
        return None
    age = now - record["fetchedAt"]
    ttl = {"ok": SUCCESS_TTL, "none": NONE_TTL, "retry": RETRY_TTL}[record["status"]]
    if age < -FUTURE_SKEW or age >= ttl:
        return None
    if record["status"] == "ok":
        png = cached_image(directory_fd, host, record["file"])
        if png is None:
            return None
        if record["version"] == 2:
            tone = record["tone"]
        else:
            tone = png_tone(png, deadline)
            try:
                write_private(directory_fd, host_key(host) + ".json",
                              record_bytes(host, "ok", record["fetchedAt"], record["file"], tone))
            except OSError:
                pass
        return {"status": "ok", "file": record["file"], "tone": tone}
    return {"status": record["status"]}


def store(directory_fd, host, status, png, now, tone=None):
    """Record the answer for HOST (and its image), then prune. Returns the result.

    TONE is the image's tone when the caller already knows it; otherwise it is
    computed from PNG here.
    """
    name = None
    if status == "ok":
        name = image_name(host, png)
        if not valid_cached_image(directory_fd, host, name):
            write_private(directory_fd, name, png)
        if tone is None:
            tone = png_tone(png)
    write_private(directory_fd, host_key(host) + ".json", record_bytes(host, status, int(now), name, tone))
    prune(directory_fd, now)
    if status == "ok":
        return {"status": "ok", "file": name, "tone": tone}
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
    # Tone analysis may run past the network deadline, but always ends well before
    # the alarm backstop could turn a fetched icon into a retry.
    tone_deadline = Deadline(BACKSTOP_SECONDS)
    directory_fd = open_cache()
    try:
        moment = time.time() if now is None else now
        cached = cached_result(directory_fd, host, moment, tone_deadline)
        if cached is not None:
            return cached
        png = tone = None
        try:
            png, pixels = fetch_image(host, deadline)
            status = "ok"
            tone = image_tone(png, pixels, tone_deadline)
        except Definitive:
            status = "none"
        except Transient:
            status = "retry"
        return store(directory_fd, host, status, png, time.time() if now is None else now, tone)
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
