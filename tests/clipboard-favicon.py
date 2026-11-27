#!/usr/bin/env python3

"""Regressions for ClipboardFavicon.py, the link-favicon helper.

Covers host eligibility and normalization, address refusal (mapped, NAT64, 6to4,
Teredo, CGNAT, and mixed results), redirect rules, the deadline and its backstop,
size limits, PNG/ICO validation and BMP-to-PNG transcoding, the PNG decoder and tone
classifier, the JSON protocol, and cache permissions, TTLs, pruning, and the
version 1 to 2 record upgrade.

No test contacts the internet. HOME and every XDG directory point into a scratch
directory; requests go to a loopback TLS server with a throwaway test CA generated
by openssl. Only inside this process are the helper's resolver, address check,
port, and CA replaced, and the real resolver is disabled outright.
"""

import hashlib
import importlib.util
import io
import json
import os
import shutil
import socket
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zlib

sys.dont_write_bytecode = True

REPOSITORY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HELPER_PATH = os.path.join(REPOSITORY, "ClipboardFavicon.py")
_specification = importlib.util.spec_from_file_location("clipboard_favicon", HELPER_PATH)
helper = importlib.util.module_from_spec(_specification)
_specification.loader.exec_module(helper)

SCRATCH = tempfile.mkdtemp(prefix="clipboard-plus-favicon-tests.")
HOME = os.path.join(SCRATCH, "home")
ISOLATED = {
    "HOME": HOME,
    "XDG_CACHE_HOME": os.path.join(HOME, ".cache"),
    "XDG_STATE_HOME": os.path.join(HOME, ".local", "state"),
    "XDG_CONFIG_HOME": os.path.join(HOME, ".config"),
    "XDG_DATA_HOME": os.path.join(HOME, ".local", "share"),
    "XDG_RUNTIME_DIR": os.path.join(SCRATCH, "runtime"),
}
os.makedirs(HOME, 0o700)
os.makedirs(ISOLATED["XDG_RUNTIME_DIR"], 0o700)
os.environ.update(ISOLATED)
# Proxies from the environment must be ignored; these would fail every request.
for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
    os.environ[name] = "http://127.0.0.1:9"

REAL_ADDRESS_ALLOWED = helper.address_allowed
REAL_LOOKUP = helper.lookup
REAL_BMP_FRAME = helper.bmp_frame
REAL_TLS_CONTEXT = helper.tls_context
REAL_DEADLINE = helper.DEADLINE_SECONDS
REAL_BACKSTOP = helper.BACKSTOP_SECONDS


def forbidden_resolver(*arguments, **keywords):
    raise AssertionError("A test reached the real resolver: %r" % (arguments[:1],))


# The helper's own lookup() calls socket.getaddrinfo; tests always replace lookup,
# and this guard turns any slip into a failure instead of a DNS query.
socket.getaddrinfo = forbidden_resolver

HOST = "favicon-fixture.com"
CDN = "cdn.favicon-fixture.com"
HOP = "hop.favicon-fixture.com"
MIXED = "mixed.favicon-fixture.com"
MISMATCH = "other-fixture.net"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


# --- Fixtures --------------------------------------------------------------------

def openssl(*arguments):
    subprocess.run(("openssl",) + arguments, cwd=SCRATCH, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def make_certificates():
    certificates = os.path.join(SCRATCH, "certificates")
    os.mkdir(certificates, 0o700)
    ca_key, ca = os.path.join(certificates, "ca.key"), os.path.join(certificates, "ca.pem")
    key, request, certificate = (os.path.join(certificates, name) for name in ("server.key", "server.csr", "server.pem"))
    extensions = os.path.join(certificates, "server.ext")
    with open(extensions, "w") as handle:
        handle.write("basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
                     "extendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\n"
                     "authorityKeyIdentifier=keyid,issuer\n"
                     "subjectAltName=DNS:%s,DNS:*.%s\n" % (HOST, HOST))
    openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
            "-keyout", ca_key, "-out", ca, "-days", "2", "-subj", "/CN=Clipboard Plus favicon test CA",
            "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
            "-keyout", key, "-out", request, "-subj", "/CN=" + HOST)
    openssl("x509", "-req", "-in", request, "-CA", ca, "-CAkey", ca_key, "-set_serial", "2",
            "-days", "2", "-out", certificate, "-extfile", extensions)
    return ca, certificate, key


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)


def make_png(width, height, extra=b""):
    raw = b"".join(b"\0" + b"".join(bytes((x * 7 % 256, y * 11 % 256, 90, 255)) for x in range(width))
                   for y in range(height))
    return (helper.PNG_SIGNATURE + png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + extra + png_chunk(b"IDAT", zlib.compress(raw)) + png_chunk(b"IEND", b""))


def padded_png(total):
    base = make_png(4, 4)
    padding = total - len(base) - 12
    image = make_png(4, 4, png_chunk(b"zzPd", b"\0" * padding))
    require(len(image) == total, "padded PNG fixture has the wrong size")
    return image


def decode_png(png):
    """(width, height, top-down RGBA) of an 8-bit RGBA, filter-0 PNG; checks CRCs."""
    require(png[:8] == helper.PNG_SIGNATURE, "transcoded output is not a PNG")
    position, idat, width, height = 8, b"", 0, 0
    while position < len(png):
        length, kind = struct.unpack(">I4s", png[position:position + 8])
        data = png[position + 8:position + 8 + length]
        crc = struct.unpack(">I", png[position + 8 + length:position + 12 + length])[0]
        require(zlib.crc32(kind + data) & 0xffffffff == crc, "bad CRC in %r" % kind)
        if kind == b"IHDR":
            width, height, depth, color = struct.unpack(">IIBB", data[:10])
            require((depth, color) == (8, 6), "transcoded PNG is not 8-bit RGBA")
        elif kind == b"IDAT":
            idat += data
        position += 12 + length
    raw = zlib.decompress(idat)
    stride = width * 4
    rows = []
    for row in range(height):
        line = raw[row * (stride + 1):(row + 1) * (stride + 1)]
        require(line[0] == 0, "unexpected PNG filter")
        rows.append(line[1:])
    return width, height, b"".join(rows)


def make_bmp(side, bits, pixel, masked=lambda x, y: False, alpha=True, compression=0, used=0, height=None):
    """An ICO bitmap; PIXEL(x, y) gives top-down RGBA, MASKED(x, y) sets the AND bit."""
    color_stride = ((side * bits + 31) // 32) * 4
    mask_stride = ((side + 31) // 32) * 4
    header = struct.pack("<IiiHHIIiiII", 40, side, side * 2 if height is None else height, 1, bits,
                         compression, 0, 0, 0, used, 0)
    color, mask = b"", b""
    for y in reversed(range(side)):
        line = bytearray()
        for x in range(side):
            r, g, b, a = pixel(x, y)
            line += bytes((b, g, r)) + (bytes((a if alpha else 0,)) if bits == 32 else b"")
        color += bytes(line) + b"\0" * (color_stride - len(line))
        bits_row = bytearray(mask_stride)
        for x in range(side):
            if masked(x, y):
                bits_row[x >> 3] |= 0x80 >> (x & 7)
        mask += bytes(bits_row)
    return header + color + mask


def make_paletted_bmp(side, bits, palette, index, masked=lambda x, y: False, used=None):
    """A paletted ICO bitmap; PALETTE holds RGB tuples, INDEX(x, y) a palette slot."""
    entries = len(palette) if used is None else used
    color_stride = ((side * bits + 31) // 32) * 4
    mask_stride = ((side + 31) // 32) * 4
    header = struct.pack("<IiiHHIIiiII", 40, side, side * 2, 1, bits, 0, 0, 0, 0,
                         0 if entries == 1 << bits else entries, 0)
    table = b"".join(bytes((b, g, r, 0)) for r, g, b in palette)
    table += b"\0" * (4 * entries - len(table))
    color, mask = b"", b""
    per_byte = 8 // bits
    for y in reversed(range(side)):
        line = bytearray(color_stride)
        for x in range(side):
            line[x // per_byte] |= index(x, y) << (8 - bits * (x % per_byte + 1))
        color += bytes(line)
        bits_row = bytearray(mask_stride)
        for x in range(side):
            if masked(x, y):
                bits_row[x >> 3] |= 0x80 >> (x & 7)
        mask += bytes(bits_row)
    return header + table + color + mask


def make_ico(frames, kind=1):
    """FRAMES: (width, height, bits, data); the directory follows the header."""
    offset = 6 + 16 * len(frames)
    table, data = b"", b""
    for width, height, bits, frame in frames:
        table += struct.pack("<BBBBHHII", width % 256, height % 256, 0, 0, 1, bits, len(frame), offset + len(data))
        data += frame
    return struct.pack("<HHH", 0, kind, len(frames)) + table + data


def response(status, body=b"", headers=(), length=True):
    lines = ["HTTP/1.1 %d Fixture" % status] + ["%s: %s" % header for header in headers]
    if length:
        lines.append("Content-Length: %d" % len(body))
    lines.append("Connection: close")
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body


class FixtureServer:
    """A loopback TLS server answering from ROUTES keyed by (Host header, path)."""

    def __init__(self, certificate, key):
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(certificate, key)
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(32)
        self.port = self.listener.getsockname()[1]
        self.routes, self.requests, self.handshakes = {}, [], 0
        self.lock = threading.Lock()
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                connection, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self.handle, args=(connection,), daemon=True).start()

    def handle(self, connection):
        secure = None
        try:
            connection.settimeout(10)
            secure = self.context.wrap_socket(connection, server_side=True)
            with self.lock:
                self.handshakes += 1
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = secure.recv(4096)
                if not chunk:
                    return
                data += chunk
            lines = data.split(b"\r\n\r\n", 1)[0].decode("latin-1").split("\r\n")
            method, path, version = lines[0].split(" ")
            headers = [tuple(part.strip() for part in line.split(":", 1)) for line in lines[1:]]
            host = [value for name, value in headers if name.lower() == "host"]
            record = {"method": method, "path": path, "version": version, "headers": headers,
                      "host": host[0] if len(host) == 1 else None}
            with self.lock:
                self.requests.append(record)
            action = self.routes.get((record["host"], path))
            if action is None:
                secure.sendall(response(404, b"missing"))
            elif callable(action):
                action(secure)
            else:
                secure.sendall(action)
        except (OSError, ValueError):
            pass
        finally:
            (secure or connection).close()

    def reset(self, routes):
        with self.lock:
            self.routes = dict(routes)
            self.requests = []
            self.handshakes = 0

    def close(self):
        self.listener.close()


class Lookups:
    """A fake resolver: host -> addresses, counting every call."""

    def __init__(self):
        self.table, self.calls = {}, []

    def __call__(self, host):
        self.calls.append(host)
        value = self.table.get(host)
        if value is None:
            raise socket.gaierror(socket.EAI_NONAME, "fixture: unknown host")
        return value() if callable(value) else list(value)


def filesystem_type(path):
    """The filesystem type of PATH, from /proc/self/mountinfo (longest mount prefix)."""
    path = os.path.realpath(path)
    best, kind = "", "unknown"
    with open("/proc/self/mountinfo") as handle:
        for line in handle:
            fields = line.split()
            mount = fields[4].replace("\\040", " ")
            separator = fields.index("-")
            if (path == mount or path.startswith(mount.rstrip("/") + "/")) and len(mount) >= len(best):
                best, kind = mount, fields[separator + 1]
    return kind


def network_forbidden(*arguments, **keywords):
    raise AssertionError("A cache hit touched the network.")


def outcome(host, seconds=3.0):
    try:
        return "ok", helper.fetch_favicon(host, helper.Deadline(seconds))
    except helper.Definitive:
        return "none", None
    except helper.Transient:
        return "retry", None


def run_main(text, arguments=("fetch",)):
    output, errors, previous = io.StringIO(), io.StringIO(), sys.stderr
    sys.stderr = errors
    try:
        status = helper.main(list(arguments), io.BytesIO(text if isinstance(text, bytes) else text.encode()), output)
    finally:
        sys.stderr = previous
    return status, output.getvalue()


def cache_listing():
    directory = cache_directory()
    return sorted(os.listdir(directory)) if os.path.isdir(directory) else None


def cache_directory():
    return os.path.join(os.environ["XDG_CACHE_HOME"], "clipboard-plus", "favicons")


def mode(path):
    return stat.S_IMODE(os.lstat(path).st_mode)


def key(host):
    return hashlib.sha256(host.encode()).hexdigest()


def write_record(directory, host, status, fetched, file=None, file_mode=0o600, version=1, **extra):
    """A cache record; version 1 by default, the layout older helpers wrote."""
    record = {"version": version, "host": host, "status": status, "fetchedAt": fetched}
    if file:
        record["file"] = file
    record.update(extra)
    path = os.path.join(directory, key(host) + ".json")
    with open(path, "w") as handle:
        json.dump(record, handle)
    os.chmod(path, file_mode)
    return path


PNG_16 = make_png(16, 16)
PNG_32 = make_png(32, 32)
PNG_64 = make_png(64, 64)

try:
    # --- Host eligibility and normalization --------------------------------------
    for value, expected in [
        ("GitHub.com", "github.com"), ("www.example.co.uk.", "www.example.co.uk"),
        ("xn--bcher-kva.xn--tckwe", "xn--bcher-kva.xn--tckwe"), ("a-b.c-d.dev", "a-b.c-d.dev"),
        ("a" * 63 + ".com", "a" * 63 + ".com"),
    ]:
        require(helper.normalize_host(value) == expected, "host %r normalized wrongly" % value)
    for value in [
        "", ".", "com", "localhost", "intranet", "app.localhost", "printer.local", "nas.lan", "router.home",
        "db.internal", "box.localdomain", "srv.corp", "srv.intranet", "x.private", "nas.home.arpa",
        "1.0.0.127.in-addr.arpa", "hidden.onion", "site.test", "site.example", "site.invalid",
        "127.0.0.1", "1.2.3.4.", "0x7f.1", "127.1", "::1", "[::1]", "2606:4700::1", "bücher.de",
        "Kelvin.com", "-bad.com", "bad-.com", "a..com", ".com", "example.c", "example.123",
        "a" * 64 + ".com", ("a" * 60 + ".") * 5 + "com", "user@example.com", "example.com:443",
        "example.com/path", "exa mple.com", "example.com..", None, 42,
    ]:
        require(helper.normalize_host(value) is None, "ineligible host %r was accepted" % (value,))

    # --- Address refusal ----------------------------------------------------------
    for address in ["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8",
                    "2a00:1450:4001:80b::200e"]:
        require(REAL_ADDRESS_ALLOWED(address), "global address %s was refused" % address)
    for address in [
        "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1",
        "100.127.255.254", "0.0.0.0", "224.0.0.1", "240.0.0.1", "255.255.255.255", "192.0.2.1",
        "198.18.0.1", "::1", "::", "fe80::1", "fe80::1%2", "fc00::1", "fd12:3456::1", "ff02::1",
        "fec0::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:100.64.0.1",
        "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::808:808", "64:ff9b:1::808:808",
        "2002:7f00:1::1", "2002:808:808::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1",
        "unsupported", "", "not-an-address",
    ]:
        require(not REAL_ADDRESS_ALLOWED(address), "address %r was not refused" % address)

    # The real lookup(): the rooted name is queried, every family is reported, and an
    # IPv6 scope survives so the address check can refuse it.
    queried = []

    def fake_getaddrinfo(host, port, family=0, kind=0, protocol=0, flags=0):
        queried.append((host, port, family, kind, protocol))
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2606:2800:220:1::1946", 443, 0, 0)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fe80::1", 443, 0, 3)),
            (socket.AF_UNIX, socket.SOCK_STREAM, 0, "", "/run/socket"),
        ]

    socket.getaddrinfo = fake_getaddrinfo
    try:
        found = REAL_LOOKUP("example.com")
    finally:
        socket.getaddrinfo = forbidden_resolver
    require(queried == [(b"example.com.", 443, socket.AF_UNSPEC, socket.SOCK_STREAM, socket.IPPROTO_TCP)],
            "lookup() did not query the rooted name: %r" % queried)
    require(found == ["93.184.216.34", "2606:2800:220:1::1946", "fe80::1%3", "unsupported"],
            "lookup() reported addresses wrongly: %r" % found)
    require(not REAL_ADDRESS_ALLOWED("fe80::1%3"), "a scoped address was allowed")

    lookups = Lookups()
    helper.lookup = lookups
    lookups.table = {
        "global.favicon-fixture.com": ["8.8.8.8", "2606:4700:4700::1111", "8.8.8.8"],
        "mixed-real.favicon-fixture.com": ["8.8.8.8", "10.0.0.1"],
        "mapped.favicon-fixture.com": ["8.8.8.8", "::ffff:192.168.0.1"],
        "nat64.favicon-fixture.com": ["64:ff9b::808:808"],
        "odd.favicon-fixture.com": ["8.8.8.8", "unsupported"],
        "empty.favicon-fixture.com": [],
    }
    require(helper.resolve("global.favicon-fixture.com", helper.Deadline(3)) == ["8.8.8.8", "2606:4700:4700::1111"],
            "resolution did not keep the validated, deduplicated addresses")
    for host in ("mixed-real.favicon-fixture.com", "mapped.favicon-fixture.com", "nat64.favicon-fixture.com",
                 "odd.favicon-fixture.com"):
        try:
            helper.resolve(host, helper.Deadline(3))
        except helper.Definitive:
            pass
        else:
            raise AssertionError("a host with a refused address was accepted: %s" % host)
    for host in ("empty.favicon-fixture.com", "unknown.favicon-fixture.com"):
        try:
            helper.resolve(host, helper.Deadline(3))
        except helper.Transient:
            pass
        else:
            raise AssertionError("a DNS failure was not transient: %s" % host)

    # DNS runs in a worker that is abandoned at the deadline.
    lookups.table["slow-dns.favicon-fixture.com"] = lambda: time.sleep(5) or ["127.0.0.1"]
    started = time.monotonic()
    require(outcome("slow-dns.favicon-fixture.com", 0.3)[0] == "retry", "slow DNS was not a retry")
    require(time.monotonic() - started < 1.0, "the deadline did not abandon slow DNS")

    # --- Redirect rules -------------------------------------------------------------
    base = (HOST, "/favicon.ico")
    for location, expected in [
        ("/icons/favicon.png", (HOST, "/icons/favicon.png")),
        ("icon.png", (HOST, "/icon.png")),
        ("https://CDN.favicon-fixture.com/a.ico?v=2#frag", (CDN, "/a.ico?v=2")),
        ("https://cdn.favicon-fixture.com:443/a.ico", (CDN, "/a.ico")),
        ("https://cdn.favicon-fixture.com", (CDN, "/")),
        ("//cdn.favicon-fixture.com/b.ico", (CDN, "/b.ico")),
    ]:
        require(helper.redirect_target(*base, location) == expected, "redirect %r resolved wrongly" % location)
    for location in [
        None, "", "http://cdn.favicon-fixture.com/a.ico", "https://cdn.favicon-fixture.com:8443/a.ico",
        "https://cdn.favicon-fixture.com:80/a.ico", "https://user@cdn.favicon-fixture.com/a.ico",
        "https://user:pw@cdn.favicon-fixture.com/a.ico", "https://127.0.0.1/a.ico", "https://[::1]/a.ico",
        "https://localhost/a.ico", "https://printer.local/a.ico", "https://intranet/a.ico",
        "https://bücher.de/a.ico", "/a b.ico", "/a\tb.ico", "/a\r\nX-Injected: 1", "ftp://cdn.favicon-fixture.com/",
        "javascript:alert(1)", "/" + "a" * 2048, "https://cdn.favicon-fixture.com:99999/",
        "https://cdn.favicon-fixture.com:x/",
    ]:
        try:
            helper.redirect_target(*base, location)
        except helper.Definitive:
            continue
        raise AssertionError("redirect %r was not refused" % (location,))
    require(helper.redirect_target(*base, "/" + "a" * 2047)[1] == "/" + "a" * 2047, "a 2048-character location was refused")

    # --- Images ----------------------------------------------------------------------
    require(helper.png_size(PNG_16) == (16, 16), "a valid PNG was refused")
    require(helper.png_size(make_png(512, 1)) == (512, 1), "a 512-pixel PNG was refused")
    for image in (make_png(513, 1), make_png(1, 513), PNG_16[:32], b"GIF89a" + PNG_16[6:]):
        require(helper.png_size(image) is None, "an out-of-limit or truncated PNG was accepted")
    zero = bytearray(make_png(1, 1))
    zero[16:20] = b"\0\0\0\0"
    zero[29:33] = struct.pack(">I", zlib.crc32(bytes(zero[12:29])) & 0xffffffff)
    require(helper.png_size(bytes(zero)) is None, "a zero-width PNG was accepted")
    corrupt = bytearray(PNG_16)
    corrupt[20] ^= 1
    require(helper.png_size(bytes(corrupt)) is None, "a PNG with a bad IHDR CRC was accepted")
    no_ihdr = helper.PNG_SIGNATURE + png_chunk(b"tEXt", b"x" * 13) + PNG_16[8:]
    require(helper.png_size(no_ihdr) is None, "a PNG without a leading IHDR was accepted")

    for body in (b"GIF89a\x01\x00\x01\x00" + b"\0" * 40, b"\xff\xd8\xff\xe0" + b"\0" * 40,
                 b'<svg xmlns="http://www.w3.org/2000/svg"/>', b"RIFF\0\0\0\0WEBPVP8 " + b"\0" * 40,
                 b"<!doctype html><title>x</title>", b"BM" + b"\0" * 60, b""):
        require(helper.favicon_png(body) is None, "a non-PNG/ICO body was accepted: %r" % body[:8])
    require(helper.favicon_png(PNG_32) == PNG_32, "a valid PNG was not stored as-is")

    # ICO with PNG frames: the largest valid one wins; an oversized one is skipped.
    ico = make_ico([(16, 16, 32, PNG_16), (0, 0, 32, make_png(600, 2)), (64, 64, 32, PNG_64), (32, 32, 32, PNG_32)])
    require(helper.favicon_png(ico) == PNG_64, "the largest valid PNG frame was not chosen")

    # 24-bit BMP: AND mask gives transparency; rows are bottom-up BGR.
    def colors(x, y):
        return (x * 30 % 256, y * 50 % 256, (x + y) * 10 % 256, 255)

    def masked(x, y):
        return (x + y) % 3 == 0

    bmp24 = make_bmp(5, 24, colors, masked)
    png = helper.favicon_png(make_ico([(5, 5, 24, bmp24)]))
    width, height, rgba = decode_png(png)
    require((width, height) == (5, 5), "BMP transcoding changed the size")
    for y in range(5):
        for x in range(5):
            r, g, b, _ = colors(x, y)
            expected = bytes((r, g, b, 0 if masked(x, y) else 255))
            got = rgba[(y * 5 + x) * 4:(y * 5 + x) * 4 + 4]
            require(got == expected, "24-bit pixel (%d, %d) is %r, expected %r" % (x, y, got, expected))

    # 32-bit BMP with alpha: the channel wins; the AND mask is ignored.
    def translucent(x, y):
        return (200, x * 40 % 256, y * 40 % 256, (x * 60 + 1) % 256)

    bmp32 = make_bmp(6, 32, translucent, lambda x, y: True)
    width, height, rgba = decode_png(helper.favicon_png(make_ico([(6, 6, 32, bmp32)])))
    require(all(rgba[(y * 6 + x) * 4:(y * 6 + x) * 4 + 4] == bytes(translucent(x, y))
                for y in range(6) for x in range(6)), "32-bit alpha was not preserved")

    # 32-bit BMP whose alpha is all zero: the AND mask decides.
    bmp32_masked = make_bmp(33, 32, colors, masked, alpha=False)
    width, height, rgba = decode_png(helper.favicon_png(make_ico([(33, 33, 32, bmp32_masked)])))
    require(all(rgba[(y * 33 + x) * 4 + 3] == (0 if masked(x, y) else 255) for y in range(33) for x in range(33)),
            "a zero-alpha 32-bit frame did not use the AND mask")

    # The largest bitmap is chosen; a valid PNG frame beats a larger bitmap.
    big = make_bmp(48, 32, colors)
    require(decode_png(helper.favicon_png(make_ico([(5, 5, 24, bmp24), (48, 48, 32, big)])))[0] == 48,
            "the largest bitmap frame was not chosen")
    require(helper.favicon_png(make_ico([(48, 48, 32, big), (16, 16, 32, PNG_16)])) == PNG_16,
            "a PNG frame did not take precedence over bitmaps")
    require(decode_png(helper.favicon_png(make_ico([(0, 0, 32, make_png(600, 2)), (5, 5, 24, bmp24)])))[0] == 5,
            "an invalid PNG frame did not fall back to the bitmap")
    require(decode_png(helper.favicon_png(make_ico([(0, 0, 32, make_bmp(256, 32, colors))])))[0] == 256,
            "a 256-pixel bitmap was refused")
    # Real encoders pad frames past the AND mask (GitHub's 16/32-pixel 32-bit frames
    # carry extra bytes); the padding is ignored, not treated as malformed.
    padded = make_bmp(16, 32, colors) + b"\0" * 192
    require(decode_png(helper.favicon_png(make_ico([(16, 16, 32, padded)])))[0] == 16,
            "a bitmap frame padded past its AND mask was refused")

    # Paletted frames (Wikipedia serves 4-bit, Stack Overflow 8-bit icons) are decoded
    # through their palette, with the AND mask for transparency.
    palette = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
    for bits in (1, 4, 8):
        slots = 2 if bits == 1 else 3
        pick = lambda x, y, slots=slots: (x + 2 * y) % slots
        frame = make_paletted_bmp(5, bits, palette[:slots], pick, masked,
                                  used=None if (1 << bits) == slots else slots)
        width, height, rgba = decode_png(helper.favicon_png(make_ico([(5, 5, bits, frame)])))
        require((width, height) == (5, 5), "a %d-bit paletted frame was refused" % bits)
        for y in range(5):
            for x in range(5):
                at = (y * 5 + x) * 4
                require(tuple(rgba[at:at + 3]) == palette[pick(x, y)],
                        "a %d-bit paletted pixel has the wrong colour" % bits)
                require(rgba[at + 3] == (0 if masked(x, y) else 255),
                        "a %d-bit paletted frame ignored its AND mask" % bits)
    # A pixel naming a slot past a short palette, or a palette longer than the depth
    # allows, rejects the frame.
    out_of_range = make_paletted_bmp(5, 4, palette[:2], lambda x, y: 2 if (x, y) == (1, 1) else 0, used=2)
    require(helper.favicon_png(make_ico([(5, 5, 4, out_of_range)])) is None,
            "a paletted index past the palette was accepted")
    too_many = bytearray(make_paletted_bmp(5, 1, palette[:2], lambda x, y: 0))
    too_many[32:36] = struct.pack("<I", 3)
    require(helper.favicon_png(make_ico([(5, 5, 1, bytes(too_many))])) is None,
            "a palette larger than the bit depth allows was accepted")
    # The richer frame wins at equal size.
    rich = make_bmp(5, 32, colors)
    plain = make_paletted_bmp(5, 8, palette, lambda x, y: 0, used=3)
    require(decode_png(helper.favicon_png(make_ico([(5, 5, 8, plain), (5, 5, 32, rich)])))[2]
            == decode_png(helper.favicon_png(make_ico([(5, 5, 32, rich)])))[2],
            "a paletted frame beat a 32-bit frame of the same size")

    # Strict directory and bitmap checks.
    for broken in [
        make_ico([(5, 5, 24, bmp24)], kind=2),
        make_ico([(5, 5, 24, bmp24)] * 17),
        struct.pack("<HHH", 0, 1, 0),
        struct.pack("<HHH", 1, 1, 1) + make_ico([(5, 5, 24, bmp24)])[6:],
        make_ico([(5, 5, 24, bmp24)])[:30],
        make_ico([(5, 5, 24, bmp24)])[:-1],
        make_ico([(5, 5, 24, make_bmp(5, 24, colors, compression=1))]),
        make_ico([(5, 5, 32, make_bmp(5, 32, colors, compression=3))]),
        make_ico([(5, 5, 24, make_bmp(5, 24, colors, used=4))]),
        make_ico([(5, 5, 24, make_bmp(5, 24, colors)[:-4])]),
        make_ico([(5, 5, 24, make_bmp(5, 24, colors, height=5))]),
        make_ico([(5, 5, 24, make_bmp(5, 24, colors, height=-10))]),
        make_ico([(0, 0, 32, make_bmp(257, 32, colors))]),
        make_ico([(5, 5, 8, struct.pack("<IiiHHIIiiII", 40, 5, 10, 1, 8, 0, 0, 0, 0, 0, 0) + b"\0" * 100)]),
    ]:
        require(helper.favicon_png(broken) is None, "a malformed or unsupported ICO was accepted")
    # An entry pointing inside the directory, or past the body, rejects the file.
    good = bytearray(make_ico([(5, 5, 24, bmp24), (16, 16, 32, PNG_16)]))
    inside = bytearray(good)
    inside[6 + 12:6 + 16] = struct.pack("<I", 10)
    past = bytearray(good)
    past[22 + 8:22 + 12] = struct.pack("<I", len(good))
    empty = bytearray(good)
    empty[22 + 8:22 + 12] = struct.pack("<I", 0)
    for broken in (inside, past, empty):
        require(helper.favicon_png(bytes(broken)) is None, "an out-of-bounds ICO entry was accepted")

    # Overlapping or repeated directory entries are refused outright, so a small
    # file cannot make the helper decode the same bytes many times.
    repeated = bytearray(make_ico([(5, 5, 24, bmp24), (5, 5, 24, bmp24)]))
    repeated[22 + 12:22 + 16] = repeated[6 + 12:6 + 16]
    require(helper.favicon_png(bytes(repeated)) is None, "a repeated ICO frame was accepted")
    overlapping = bytearray(make_ico([(5, 5, 24, bmp24), (5, 5, 24, bmp24)]))
    first_offset = struct.unpack("<I", bytes(overlapping[6 + 12:6 + 16]))[0]
    overlapping[22 + 12:22 + 16] = struct.pack("<I", first_offset + 4)
    overlapping[22 + 8:22 + 12] = struct.pack("<I", len(bmp24) - 4)
    require(helper.favicon_png(bytes(overlapping)) is None, "overlapping ICO frames were accepted")

    # Only the best bitmap is decoded; the next one only if the best fails to decode.
    decoded = []

    def counting_bmp_frame(frame):
        decoded.append(len(frame))
        return REAL_BMP_FRAME(frame)

    helper.bmp_frame = counting_bmp_frame
    try:
        sizes = [16, 48, 24, 32, 8]
        frames = [(side, side, 32, make_bmp(side, 32, colors)) for side in sizes]
        require(decode_png(helper.favicon_png(make_ico(frames)))[0] == 48, "the largest of many bitmaps was not chosen")
        require(len(decoded) == 1, "%d bitmap frames were decoded instead of one" % len(decoded))
        decoded[:] = []
        broken_best = make_paletted_bmp(48, 4, [(1, 2, 3)] * 2, lambda x, y: 3 if (x, y) == (0, 0) else 0, used=2)
        frames = [(48, 48, 4, broken_best), (24, 24, 24, make_bmp(24, 24, colors)), (8, 8, 24, make_bmp(8, 24, colors))]
        require(decode_png(helper.favicon_png(make_ico(frames)))[0] == 24, "a failed best frame did not fall back")
        require(len(decoded) == 2, "fallback decoded %d frames instead of two" % len(decoded))
    finally:
        helper.bmp_frame = REAL_BMP_FRAME
    started = time.monotonic()
    many = make_ico([(0, 0, 8, make_paletted_bmp(256, 8, [(x, x, x) for x in range(256)], lambda x, y: (x + y) % 256))]
                    + [(16, 16, 8, make_paletted_bmp(16, 8, [(9, 9, 9)], lambda x, y: 0, used=1))] * 15)
    require(helper.favicon_png(many) is not None, "a 16-frame paletted ICO was refused")
    require(time.monotonic() - started < 1.0, "a 16-frame ICO took %.2f s" % (time.monotonic() - started))

    # --- Tone: the PNG decoder ----------------------------------------------------
    # An independent encoder: native-depth samples, every filter type, PLTE, tRNS.
    def paeth_reference(a, b, c):
        p = a + b - c
        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
        if pa <= pb and pa <= pc:
            return a
        return b if pb <= pc else c

    paeth_ties = {"a": 0, "b": 0}

    def tone_png(width, height, color, depth, rows, filters=(0,), palette=None, trns=None,
                 interlace=0, pad_bits=False):
        channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
        bpp = max(1, (channels * depth + 7) // 8)
        raw, previous = b"", None
        for y, row in enumerate(rows):
            if depth < 8:
                bits = "".join(format(value, "0%db" % depth) for pixel in row for value in pixel)
                bits += ("1" if pad_bits else "0") * (-len(bits) % 8)
                line = bytes(int(bits[i:i + 8], 2) for i in range(0, len(bits), 8))
            elif depth == 8:
                line = bytes(value for pixel in row for value in pixel)
            else:
                line = b"".join(struct.pack(">H", value) for pixel in row for value in pixel)
            previous = previous if previous is not None else bytes(len(line))
            kind = filters[y % len(filters)]
            out = bytearray()
            for i, value in enumerate(line):
                a = line[i - bpp] if i >= bpp else 0
                b = previous[i]
                c = previous[i - bpp] if i >= bpp else 0
                if kind == 4:
                    # The ties whose order changes the result: a over c, and b over c.
                    p = a + b - c
                    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                    paeth_ties["a"] += pa == pc < pb and a != c
                    paeth_ties["b"] += pb == pc < pa and b != c
                predictor = (0, a, b, (a + b) // 2, paeth_reference(a, b, c), 0)[kind]
                out.append((value - predictor) & 255)
            raw += bytes((kind,)) + bytes(out)
            previous = line
        chunks = png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, depth, color, 0, 0, interlace))
        if palette is not None:
            chunks += png_chunk(b"PLTE", b"".join(bytes(entry) for entry in palette))
        if trns is not None:
            chunks += png_chunk(b"tRNS", trns)
        return (helper.PNG_SIGNATURE + chunks + png_chunk(b"IDAT", zlib.compress(raw))
                + png_chunk(b"IEND", b""))

    def decoded(png):
        result = helper.png_pixels(png, time.monotonic() + 10)
        require(result is not None, "a valid PNG was not decoded")
        return result

    def expect_pixels(png, width, height, expected, label):
        got = decoded(png)
        require(got[:2] == (width, height), "%s: decoded size %r" % (label, got[:2]))
        require(got[2] == bytes(expected), "%s: decoded pixels differ" % label)

    import random
    generator = random.Random(20261127)
    all_filters = (0, 1, 2, 3, 4)

    def sample_rows(width, height, channels, top):
        # A small alphabet makes Paeth ties frequent.
        alphabet = sorted({0, top, top // 2, top // 3, 1 if top else 0})
        return [[tuple(generator.choice(alphabet) for _ in range(channels)) for _ in range(width)]
                for _ in range(height)]

    for width, height in ((13, 9), (1, 1), (512, 1)):
        # Gray, every depth, with and without a colour key.
        for depth in (1, 2, 4, 8, 16):
            top = (1 << depth) - 1
            rows = sample_rows(width, height, 1, top)
            for color_key in (None, top // 2 if depth > 1 else 1):
                trns = None if color_key is None else struct.pack(">H", color_key)
                png = tone_png(width, height, 0, depth, rows, all_filters, trns=trns, pad_bits=True)
                expected = bytearray()
                for row in rows:
                    for (value,) in row:
                        level = value >> 8 if depth == 16 else value * (255 // top)
                        expected += bytes((level, level, level, 0 if value == color_key else 255))
                expect_pixels(png, width, height, expected, "gray %d-bit key %r %dx%d" % (depth, color_key, width, height))
        # RGB 8/16 with and without a colour key; gray+alpha and RGBA 8/16.
        for depth in (8, 16):
            top = (1 << depth) - 1
            rows = sample_rows(width, height, 3, top)
            for color_key in (None, rows[0][0]):
                trns = None if color_key is None else struct.pack(">HHH", *color_key)
                png = tone_png(width, height, 2, depth, rows, all_filters, trns=trns)
                shift = 8 if depth == 16 else 0
                expected = b"".join(bytes([v >> shift for v in pixel] + [0 if pixel == color_key else 255])
                                    for row in rows for pixel in row)
                expect_pixels(png, width, height, expected, "RGB %d-bit key %r" % (depth, color_key))
            rows = sample_rows(width, height, 2, top)
            expected = b"".join(bytes((g >> shift, g >> shift, g >> shift, a >> shift)) for row in rows for g, a in row)
            expect_pixels(tone_png(width, height, 4, depth, rows, all_filters), width, height, expected,
                          "gray+alpha %d-bit" % depth)
            rows = sample_rows(width, height, 4, top)
            expected = b"".join(bytes(v >> shift for v in pixel) for row in rows for pixel in row)
            expect_pixels(tone_png(width, height, 6, depth, rows, all_filters), width, height, expected,
                          "RGBA %d-bit" % depth)
        # Indexed, every depth, PLTE plus a tRNS shorter than the palette.
        for depth in (1, 2, 4, 8):
            entries = min(1 << depth, 5)
            palette = [(generator.randrange(256), generator.randrange(256), generator.randrange(256))
                       for _ in range(entries)]
            trns = bytes((0, 128))[:entries - 1]
            rows = [[(generator.randrange(entries),) for _ in range(width)] for _ in range(height)]
            png = tone_png(width, height, 3, depth, rows, all_filters, palette=palette, trns=trns, pad_bits=True)
            expected = b"".join(bytes(palette[index]) + bytes((trns[index] if index < len(trns) else 255,))
                                for row in rows for (index,) in row)
            expect_pixels(png, width, height, expected, "indexed %d-bit" % depth)
    require(paeth_ties["a"] > 0 and paeth_ties["b"] > 0, "the fixtures never exercised Paeth ties: %r" % paeth_ties)

    # Indexed images: an index past the palette, no PLTE, PLTE after IDAT, tRNS
    # longer than the palette. RGBA with tRNS, an unknown critical chunk, IDAT split
    # by another chunk, bad CRCs, and unknown filter types are refused too.
    indexed = tone_png(3, 1, 3, 8, [[(0,), (1,), (2,)]], palette=[(1, 2, 3)] * 2)
    require(helper.png_pixels(indexed, time.monotonic() + 10) is None, "an index past the palette was decoded")
    body_rows = [[(0, 0, 0, 255)] * 4] * 4
    plain = tone_png(4, 4, 6, 8, body_rows)
    ihdr_end = 33
    idat_start = plain.index(b"IDAT") - 4
    idat_chunk = plain[idat_start:plain.index(b"IEND") - 4]
    for broken, label in [
        (tone_png(2, 1, 3, 8, [[(0,), (0,)]]), "indexed without PLTE"),
        (tone_png(2, 1, 3, 8, [[(0,), (0,)]], palette=[(1, 2, 3)], trns=b"\0\0"), "tRNS longer than PLTE"),
        (tone_png(2, 1, 6, 8, [[(0, 0, 0, 0)] * 2], trns=b"\0\0"), "tRNS on RGBA"),
        (plain[:ihdr_end] + png_chunk(b"ZZZZ", b"x") + plain[ihdr_end:], "unknown critical chunk"),
        (plain[:idat_start] + png_chunk(b"IDAT", b"") + png_chunk(b"tEXt", b"a\0b") + plain[idat_start:],
         "IDAT split by another chunk"),
        (plain[:idat_start] + idat_chunk + png_chunk(b"PLTE", b"\0\0\0") + plain[idat_start + len(idat_chunk):],
         "PLTE after IDAT"),
        (plain[:-1], "truncated IEND"),
        (plain[:idat_start] + plain[idat_start + len(idat_chunk):], "no IDAT"),
        (tone_png(4, 4, 6, 8, body_rows, filters=(5,)), "filter type 5"),
    ]:
        require(helper.png_tone(broken) == "", "%s did not fail open" % label)
        require(helper.png_pixels(broken, time.monotonic() + 10) is None, "%s was decoded" % label)
    bad_crc = bytearray(plain)
    bad_crc[idat_start + 8] ^= 0xff
    require(helper.png_pixels(bytes(bad_crc), time.monotonic() + 10) is None, "an IDAT with a bad CRC was decoded")
    # Unknown ancillary chunks are skipped, CRC and all.
    ancillary = plain[:ihdr_end] + png_chunk(b"zzPd", b"\0" * 64)[:-1] + b"\0" + plain[ihdr_end:]
    require(decoded(ancillary)[2] == bytes((0, 0, 0, 255)) * 16, "an unknown ancillary chunk broke decoding")

    def adler_stream(chunks):
        compressor = zlib.compressobj(9)
        return b"".join(compressor.compress(chunk) for chunk in chunks) + compressor.flush()

    def png_with_idat(width, height, color, depth, idat, interlace=0):
        return (helper.PNG_SIGNATURE + png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, depth, color, 0, 0, interlace))
                + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b""))

    exact = b"".join(b"\0" + bytes(16) for _ in range(4))
    # Colour type and depth pairs PNG does not define.
    for color, depth in ((6, 4), (2, 1), (4, 2), (3, 16), (1, 8), (0, 3)):
        require(helper.png_pixels(png_with_idat(4, 4, color, depth, zlib.compress(exact)), time.monotonic() + 10) is None,
                "colour type %d at %d bits was decoded" % (color, depth))

    # A zlib bomb is capped at the expected size, quickly.
    bomb = png_with_idat(512, 512, 6, 8, adler_stream([bytes(1 << 20)] * 64))
    require(len(bomb) < helper.MAX_BODY and helper.png_size(bomb) == (512, 512), "the bomb fixture is not a stored-size PNG")
    started = time.monotonic()
    require(helper.png_tone(bomb) == "", "a zlib bomb produced a tone")
    require(time.monotonic() - started < 0.2, "a zlib bomb took %.2f s" % (time.monotonic() - started))
    # Too little data, trailing data inside the stream, and a corrupt stream.
    require(decoded(png_with_idat(4, 4, 6, 8, zlib.compress(exact))) is not None, "an exact IDAT was refused")
    for idat, label in [(zlib.compress(exact[:-1]), "short"), (zlib.compress(exact + b"\0"), "long"),
                        (zlib.compress(exact)[:-4], "unterminated"),
                        (zlib.compress(exact)[:6] + b"\xff\xff" + zlib.compress(exact)[8:], "corrupt")]:
        require(helper.png_tone(png_with_idat(4, 4, 6, 8, idat)) == "", "a %s IDAT produced a tone" % label)
    # Adam7 is not decoded: tone "", the image is still usable.
    adam7 = png_with_idat(4, 4, 6, 8, zlib.compress(exact), interlace=1)
    require(helper.favicon_png(adam7) == adam7 and helper.png_tone(adam7) == "", "Adam7 was not stored with tone \"\"")

    # A 512x512 RGBA Paeth image decodes well inside the budget; a budget that runs
    # out (before or during the decode) gives up.
    worst_raw = b"".join(b"\x04" + bytes(generator.getrandbits(8) for _ in range(512 * 4)) for _ in range(512))
    worst = png_with_idat(512, 512, 6, 8, zlib.compress(worst_raw))
    started = time.monotonic()
    require(helper.png_pixels(worst, started + helper.TONE_BUDGET_SECONDS) is not None,
            "a 512x512 Paeth image ran out of budget")
    paeth_seconds = time.monotonic() - started
    require(paeth_seconds < 0.8 * helper.TONE_BUDGET_SECONDS, "a 512x512 Paeth decode took %.3f s" % paeth_seconds)
    print("note: 512x512 RGBA Paeth decode took %.3f s (budget %.1f s)" % (paeth_seconds, helper.TONE_BUDGET_SECONDS))
    require(helper.png_pixels(worst, time.monotonic() - 1) is None, "an exhausted budget still decoded")
    started = time.monotonic()
    require(helper.png_pixels(worst, started + 0.03) is None, "a budget ending mid-decode was ignored")
    require(time.monotonic() - started < 0.15, "a budget ending mid-decode was not checked often enough")
    nearly = helper.Deadline(helper.TONE_MARGIN_SECONDS)
    require(helper.png_tone(make_png(4, 4), nearly) == "" and helper.tone_end(nearly) is None,
            "tone analysis ran into the backstop margin")

    # --- Tone: the classifier -------------------------------------------------------
    def canvas(side=32):
        return [[(0, 0, 0, 0)] * side for _ in range(side)]

    def coverage(inside, x, y):
        # 4x4 supersampling gives anti-aliased edges.
        hits = sum(inside(x + (i + 0.5) / 4, y + (j + 0.5) / 4) for i in range(4) for j in range(4))
        return hits / 16.0

    def paint(image, inside, color, alpha=255):
        side = len(image)
        for y in range(side):
            for x in range(side):
                amount = coverage(inside, x, y)
                if amount:
                    image[y][x] = tuple(color) + (round(alpha * amount),)
        return image

    def disc(cx, cy, radius):
        return lambda x, y: (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2

    def rounded(side, radius, inset=0):
        low, high = inset, side - inset

        def inside(x, y):
            if not (low <= x <= high and low <= y <= high):
                return False
            nx = min(max(x, low + radius), high - radius)
            ny = min(max(y, low + radius), high - radius)
            return (x - nx) ** 2 + (y - ny) ** 2 <= radius ** 2
        return inside

    def rect(x0, y0, x1, y1):
        return lambda x, y: x0 <= x < x1 and y0 <= y < y1

    def hex_color(text):
        return tuple(int(text[i:i + 2], 16) for i in (0, 2, 4))

    def classify(image):
        side = len(image)
        png = tone_png(side, side, 6, 8, image, all_filters)
        return helper.png_tone(png)

    def octocat_like(color=(0, 0, 0)):
        # A dark disc with a light-free cut-out (head, ears, tail) like GitHub's mark.
        image = paint(canvas(), disc(16, 16, 15.5), color)
        cut = [disc(16, 15, 7), rect(9, 7, 12, 12), rect(20, 7, 23, 12), rect(13, 20, 19, 30)]
        for y in range(32):
            for x in range(32):
                if any(coverage(shape, x, y) > 0.5 for shape in cut):
                    image[y][x] = (0, 0, 0, 0)
        return image

    silhouette = disc(16, 16, 11)
    cases = [
        ("GitHub-like dark cut-out", octocat_like(), "dark"),
        ("#0d1b3e silhouette", paint(canvas(), silhouette, hex_color("0d1b3e")), "dark"),
        ("#000080 silhouette", paint(canvas(), silhouette, hex_color("000080")), "dark"),
        ("white silhouette", paint(canvas(), silhouette, (255, 255, 255)), "light"),
        ("#cccccc silhouette", paint(canvas(), silhouette, hex_color("cccccc")), "light"),
        ("#fff8c5 silhouette", paint(canvas(), silhouette, hex_color("fff8c5")), "light"),
        ("#808080 silhouette", paint(canvas(), silhouette, (128, 128, 128)), ""),
        ("#0000ff silhouette", paint(canvas(), silhouette, (0, 0, 255)), ""),
        ("#f7df1e silhouette", paint(canvas(), silhouette, hex_color("f7df1e")), ""),
        ("fully transparent", canvas(), ""),
        ("alpha 90 dark silhouette", paint(canvas(), silhouette, (0, 0, 0), 90), "dark"),
        ("alpha 90 light silhouette", paint(canvas(), silhouette, (255, 255, 255), 90), "light"),
    ]
    multicolor = canvas()
    for color, area in (((234, 67, 53), rect(0, 0, 16, 16)), ((52, 168, 83), rect(16, 0, 32, 16)),
                        ((66, 133, 244), rect(0, 16, 16, 32)), ((251, 188, 5), rect(16, 16, 32, 32))):
        paint(multicolor, lambda x, y, area=area: area(x, y) and silhouette(x, y), color)
    cases.append(("multicolor", multicolor, ""))
    # A thin fringe of low alpha around a dark or light shape does not change it.
    for color, tone in (((0, 0, 0), "dark"), ((255, 255, 255), "light")):
        image = paint(canvas(), disc(16, 16, 12), color, 60)
        paint(image, disc(16, 16, 11), color)
        cases.append(("anti-aliased fringe %s" % tone, image, tone))
    # Icons that carry their own contrast stay as they are.
    opaque = [[(17, 17, 17, 255)] * 32 for _ in range(32)]
    paint(opaque, rect(15, 6, 16, 26), (255, 255, 255))
    paint(opaque, rect(6, 15, 26, 16), (255, 255, 255))
    cases.append(("opaque dark square with a thin white glyph", opaque, ""))
    plus = lambda x, y: rect(14, 6, 18, 26)(x, y) or rect(6, 14, 26, 18)(x, y)
    thin = lambda x, y: rect(15, 6, 16, 26)(x, y) or rect(6, 15, 26, 16)(x, y)
    for label, shape, glyph in [("dark rounded square", rounded(32, 6), plus),
                                ("dark rounded square, thin glyph", rounded(32, 6), thin),
                                ("black circle", disc(16, 16, 15.5), plus)]:
        image = paint(canvas(), shape, (12, 12, 14))
        paint(image, glyph, (255, 255, 255))
        cases.append((label + " with a white glyph", image, ""))
    image = paint(canvas(), rounded(32, 8), (255, 255, 255))
    paint(image, plus, (0, 0, 0))
    cases.append(("white rounded square with a black glyph", image, ""))
    cases.append(("opaque white square", [[(255, 255, 255, 255)] * 32 for _ in range(32)], ""))
    for label, image, tone in cases:
        require(classify(image) == tone, "%s was classified %r, expected %r" % (label, classify(image), tone))
    # A 512-pixel icon is sampled every 4 pixels on its real pixels, not a blurred
    # downscale: a 24-pixel light stripe inside a large dark mark still counts.
    big_side = 512
    big = [[(0, 0, 0, 0)] * big_side for _ in range(big_side)]
    for y in range(40, 472):
        for x in range(40, 472):
            big[y][x] = (0, 0, 0, 255) if not 240 <= x < 264 else (255, 255, 255, 255)
    require(helper.rgba_tone(big_side, big_side, b"".join(bytes(p) for row in big for p in row)) == "",
            "a light stroke inside a large dark mark was missed")

    # ICO bitmaps reuse the RGBA they were decoded to.
    for color, tone in (((0, 0, 0), "dark"), ((255, 255, 255), "light")):
        shape = disc(8, 8, 6)
        frame = make_bmp(16, 32, lambda x, y: tuple(color) + (255,) if shape(x + 0.5, y + 0.5) else (0, 0, 0, 0))
        image, pixels = helper.favicon_image(make_ico([(16, 16, 32, frame)]))
        require(pixels is not None and helper.image_tone(image, pixels) == tone and helper.png_tone(image) == tone,
                "a %s ICO bitmap was not classified %s" % (tone, tone))
    require(helper.favicon_image(make_ico([(16, 16, 32, PNG_16)])) == (PNG_16, None),
            "an ICO PNG frame carried decoded pixels")

    # --- Requests against the loopback TLS server ----------------------------------
    ca, certificate, server_key = make_certificates()
    server = FixtureServer(certificate, server_key)
    test_context = ssl.create_default_context(cafile=ca)
    test_context.minimum_version = ssl.TLSVersion.TLSv1_2
    helper.tls_context = lambda: test_context
    helper.HTTPS_PORT = server.port
    # Only loopback passes inside these tests, so nothing but the fixture server is reachable.
    helper.address_allowed = lambda address: address == "127.0.0.1"
    lookups.table.update({HOST: ["127.0.0.1"], CDN: ["127.0.0.1"], HOP: ["127.0.0.1"],
                          MIXED: ["127.0.0.1", "10.0.0.1"], MISMATCH: ["127.0.0.1"]})

    # Every connection the helper makes must target a validated IP literal: a host
    # name here would be resolved inside CPython's C connect, past every check.
    connect_targets = []
    real_socket_connect = socket.socket.connect

    def spying_connect(self, address):
        connect_targets.append(address)
        require(isinstance(address, tuple) and address[0] == "127.0.0.1",
                "the helper connected to %r" % (address,))
        return real_socket_connect(self, address)

    def forbidden_create_connection(*arguments, **keywords):
        raise AssertionError("the helper used socket.create_connection")

    socket.socket.connect = spying_connect
    socket.create_connection = forbidden_create_connection

    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32, [("Content-Type", "image/png")])})
    lookups.calls, connect_targets[:] = [], []
    require(outcome(HOST) == ("ok", PNG_32), "a plain PNG favicon was not fetched")
    require(len(server.requests) == 1, "one favicon needed more than one request")
    require(lookups.calls == [HOST], "one fetch resolved %r instead of the host once" % lookups.calls)
    require(connect_targets == [("127.0.0.1", server.port)], "the fetch connected to %r" % connect_targets)

    sent = server.requests[0]
    names = [name.lower() for name, _ in sent["headers"]]
    values = {name.lower(): value for name, value in sent["headers"]}
    require(sent["method"] == "GET" and sent["path"] == "/favicon.ico", "the request was not GET /favicon.ico")
    require(names.count("host") == 1 and values["host"] == HOST, "the Host header was not the bare host")
    require(values.get("accept-encoding") == "identity", "the request did not ask for identity encoding")
    require(values.get("user-agent") == "Mozilla/5.0", "the user agent was not generic")
    require(not {"cookie", "authorization", "referer", "proxy-authorization"} & set(names),
            "the request carried credentials or a referer")

    # DNS rebinding: a second lookup would return a private address; it must never
    # happen, and the connection goes to the address validated first.
    rebinding = "rebind.favicon-fixture.com"
    answers = [["127.0.0.1"], ["10.0.0.7"]]
    lookups.table[rebinding] = lambda: answers.pop(0)
    server.reset({(rebinding, "/favicon.ico"): response(200, PNG_16)})
    connect_targets[:] = []
    require(outcome(rebinding) == ("ok", PNG_16), "the rebinding fixture was not fetched")
    require(answers == [["10.0.0.7"]], "the host was resolved a second time")
    require(connect_targets == [("127.0.0.1", server.port)], "a rebinding host was connected to %r" % connect_targets)

    # A host whose name is not in the certificate, and a CA the system does not trust.
    server.reset({(MISMATCH, "/favicon.ico"): response(200, PNG_32)})
    require(outcome(MISMATCH)[0] == "retry", "a certificate for another name was accepted")
    require(not server.requests, "a request was sent over an unverified connection")
    helper.tls_context = REAL_TLS_CONTEXT
    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
    require(outcome(HOST)[0] == "retry", "an untrusted certificate was accepted")
    require(not server.requests, "a request was sent to an untrusted server")
    helper.tls_context = lambda: test_context

    closed = socket.socket()
    closed.bind(("127.0.0.1", 0))
    closed_port = closed.getsockname()[1]
    closed.close()
    helper.HTTPS_PORT = closed_port
    require(outcome(HOST)[0] == "retry", "a refused connection was not a retry")
    helper.HTTPS_PORT = server.port

    # Status handling.
    for status, expected in [(404, "none"), (410, "none"), (403, "none"), (204, "none"), (300, "none"),
                             (304, "none"), (500, "retry"), (503, "retry"), (429, "retry"), (408, "retry")]:
        server.reset({(HOST, "/favicon.ico"): response(status, b"x")})
        require(outcome(HOST)[0] == expected, "HTTP %d was not %s" % (status, expected))

    # Bodies that are not a usable image, encodings, and size limits.
    for body, headers in [
        (b"<!doctype html><title>Not found</title>", [("Content-Type", "text/html")]),
        (b"GIF89a\x01\x00\x01\x00" + b"\0" * 30, []),
        (b'<svg xmlns="http://www.w3.org/2000/svg"/>', [("Content-Type", "image/svg+xml")]),
        (zlib.compress(PNG_32), [("Content-Encoding", "deflate")]),
        (PNG_32, [("Content-Encoding", "gzip")]),
        (make_png(600, 1), []),
    ]:
        server.reset({(HOST, "/favicon.ico"): response(200, body, headers)})
        require(outcome(HOST)[0] == "none", "an unusable body was not none: %r" % (headers or body[:8]))
    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32, [("Content-Encoding", "identity")])})
    require(outcome(HOST) == ("ok", PNG_32), "identity encoding was refused")

    limit_png = padded_png(helper.MAX_BODY)
    server.reset({(HOST, "/favicon.ico"): response(200, limit_png)})
    require(outcome(HOST) == ("ok", limit_png), "a PNG of exactly 256 KiB was refused")
    server.reset({(HOST, "/favicon.ico"): response(200, padded_png(helper.MAX_BODY + 1))})
    require(outcome(HOST)[0] == "none", "a body over 256 KiB was accepted")
    server.reset({(HOST, "/favicon.ico"): response(200, padded_png(helper.MAX_BODY + 1), length=False)})
    require(outcome(HOST)[0] == "none", "an unannounced body over 256 KiB was accepted")

    def announced_only(secure):
        # Announces a huge body, sends a little, and holds the connection open.
        secure.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 99999999\r\n\r\n" + PNG_16)
        time.sleep(2)

    server.reset({(HOST, "/favicon.ico"): announced_only})
    started = time.monotonic()
    require(outcome(HOST)[0] == "none", "an announced oversized body was not refused")
    require(time.monotonic() - started < 1.0, "an announced oversized body was read")

    def chunked(secure):
        secure.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
        piece = b"\0" * 65536
        for _ in range(5):
            secure.sendall(b"%x\r\n" % len(piece) + piece + b"\r\n")
        secure.sendall(b"0\r\n\r\n")

    server.reset({(HOST, "/favicon.ico"): chunked})
    require(outcome(HOST)[0] == "none", "a chunked body over 256 KiB was accepted")

    # Redirects: re-checked hop by hop, at most two.
    server.reset({
        (HOST, "/favicon.ico"): response(301, headers=[("Location", "/static/icon.png")]),
        (HOST, "/static/icon.png"): response(200, PNG_16),
    })
    require(outcome(HOST) == ("ok", PNG_16), "a relative redirect was not followed")
    lookups.calls = []
    server.reset({
        (HOST, "/favicon.ico"): response(302, headers=[("Location", "https://%s/a.ico" % HOP)]),
        (HOP, "/a.ico"): response(308, headers=[("Location", "https://%s/b.ico" % CDN)]),
        (CDN, "/b.ico"): response(200, make_ico([(16, 16, 32, PNG_16)])),
    })
    require(outcome(HOST) == ("ok", PNG_16), "two redirects across hosts were not followed")
    require(lookups.calls == [HOST, HOP, CDN], "a redirect hop did not resolve its host afresh")
    require([request["host"] for request in server.requests] == [HOST, HOP, CDN],
            "a redirect hop did not send its own Host header")
    require(server.handshakes == 3, "a redirect hop reused a connection")
    server.reset({
        (HOST, "/favicon.ico"): response(301, headers=[("Location", "/1")]),
        (HOST, "/1"): response(301, headers=[("Location", "/2")]),
        (HOST, "/2"): response(301, headers=[("Location", "/3")]),
        (HOST, "/3"): response(200, PNG_16),
    })
    require(outcome(HOST)[0] == "none", "a third redirect was followed")
    require([request["path"] for request in server.requests] == ["/favicon.ico", "/1", "/2"],
            "redirects went past the limit")
    for headers in ([("Location", "http://%s/x.png" % CDN)], [("Location", "https://%s:8443/x.png" % CDN)],
                    [("Location", "https://127.0.0.1/x.png")], [("Location", "https://%s/x.png" % MIXED)],
                    [("Location", "/a"), ("Location", "/b")], []):
        server.reset({(HOST, "/favicon.ico"): response(302, headers=headers),
                      (CDN, "/x.png"): response(200, PNG_16), (MIXED, "/x.png"): response(200, PNG_16),
                      (HOST, "/a"): response(200, PNG_16)})
        require(outcome(HOST)[0] == "none", "a refused redirect was followed: %r" % headers)
        require(len(server.requests) == 1, "a refused redirect target was contacted: %r" % headers)

    # The deadline covers headers and every body chunk.
    def late_headers(secure):
        time.sleep(1.5)
        secure.sendall(response(200, PNG_16))

    server.reset({(HOST, "/favicon.ico"): late_headers})
    started = time.monotonic()
    require(outcome(HOST, 0.5)[0] == "retry", "late headers were not a retry")
    require(time.monotonic() - started < 1.2, "late headers outlived the deadline")

    def slow_body(secure):
        secure.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(PNG_32))
        for index in range(len(PNG_32)):
            secure.sendall(PNG_32[index:index + 1])
            time.sleep(0.05)

    server.reset({(HOST, "/favicon.ico"): slow_body})
    started = time.monotonic()
    require(outcome(HOST, 0.5)[0] == "retry", "a trickling body was not a retry")
    require(time.monotonic() - started < 1.2, "a trickling body outlived the deadline")

    # One budget for the whole chain: each hop alone fits, the three together do not.
    def delayed(answer):
        def handler(secure):
            time.sleep(0.35)
            secure.sendall(answer)
        return handler

    chain = {
        (HOST, "/favicon.ico"): delayed(response(302, headers=[("Location", "https://%s/a" % HOP)])),
        (HOP, "/a"): delayed(response(302, headers=[("Location", "https://%s/b" % CDN)])),
        (CDN, "/b"): delayed(response(200, PNG_16)),
    }
    server.reset(chain)
    require(outcome(HOST, 2.0) == ("ok", PNG_16), "the delayed redirect chain failed within a generous budget")
    server.reset(chain)
    started = time.monotonic()
    require(outcome(HOST, 0.8)[0] == "retry", "the deadline was reset for each redirect hop")
    require(time.monotonic() - started < 1.0, "a redirect chain outlived the deadline")

    # A header drip keeps every single read alive; the alarm backstop ends it.
    def dripping_headers(secure):
        try:
            secure.sendall(b"HTTP/1.1 200 OK\r\n")
            for _ in range(100):
                secure.sendall(b"X-Drip: 1\r\n")
                time.sleep(0.1)
        except OSError:
            pass

    lookups.table["drip." + HOST] = ["127.0.0.1"]
    server.reset({("drip." + HOST, "/favicon.ico"): dripping_headers})
    helper.DEADLINE_SECONDS, helper.BACKSTOP_SECONDS = 0.5, 1
    started = time.monotonic()
    status, output = run_main("drip." + HOST + "\n")
    elapsed = time.monotonic() - started
    helper.DEADLINE_SECONDS, helper.BACKSTOP_SECONDS = REAL_DEADLINE, REAL_BACKSTOP
    require((status, output) == (0, '{"status": "retry"}\n'), "the backstop did not answer retry: %r" % output)
    require(0.9 < elapsed < 2.0, "the alarm backstop did not end a dripping response (%.2fs)" % elapsed)

    require(connect_targets and all(target[0] == "127.0.0.1" for target in connect_targets),
            "a connection targeted something other than the validated loopback address")

    # --- JSON protocol ----------------------------------------------------------------
    before = cache_listing()
    require(run_main("x", ()) == (2, ""), "missing arguments produced output")
    require(run_main("x", ("fetch", "extra")) == (2, ""), "extra arguments produced output")
    require(run_main(HOST + "\n", ("get",)) == (2, ""), "an unknown command produced output")
    for text in ("localhost\n", "127.0.0.1\n", "\n", "", "a b.com\n", HOST + "\n" + HOST + "\n",
                 HOST + "\r\n", "bücher.de\n", b"\xff\xfe.com\n", "a" * 600 + ".com\n"):
        require(run_main(text) == (0, '{"status": "none"}\n'), "ineligible input %r was not none" % (text,))
    require(cache_listing() == before, "an ineligible host changed the cache")

    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
    status, output = run_main(HOST.upper() + ".\n")
    name = "%s-%s.png" % (key(HOST), hashlib.sha256(PNG_32).hexdigest()[:16])
    # PNG_32 is an opaque gradient square, so its tone is "".
    ok_line = '{"status": "ok", "file": "%s", "tone": ""}\n' % name
    require((status, output) == (0, ok_line), "the ok line was wrong: %r" % output)

    # The real command line, with an isolated environment, for inputs that can never
    # reach the network.
    cli_home = os.path.join(SCRATCH, "cli-home")
    os.mkdir(cli_home, 0o700)
    environment = {"PATH": "/usr/bin:/bin", "HOME": cli_home, "XDG_CACHE_HOME": cli_home + "/.cache",
                   "XDG_STATE_HOME": cli_home + "/.local/state", "XDG_CONFIG_HOME": cli_home + "/.config",
                   "XDG_DATA_HOME": cli_home + "/.local/share", "XDG_RUNTIME_DIR": ISOLATED["XDG_RUNTIME_DIR"]}
    interpreter = "/usr/bin/python3"
    for text in (b"localhost\n", b"127.0.0.1\n", b"printer.local\n", b"\n", b"b\xc3\xbccher.de\n"):
        result = subprocess.run([interpreter, "-I", "-S", "-B", HELPER_PATH, "fetch"], input=text,
                                capture_output=True, env=environment, timeout=10)
        require(result.returncode == 0 and result.stdout == b'{"status": "none"}\n',
                "the CLI did not answer none for %r: %r" % (text, result))
    result = subprocess.run([interpreter, "-I", "-S", "-B", HELPER_PATH], input=b"localhost\n",
                            capture_output=True, env=environment, timeout=10)
    require(result.returncode == 2 and result.stdout == b"" and result.stderr, "bad CLI usage was not refused")
    require(not os.path.exists(cli_home + "/.cache"), "the CLI created a cache for ineligible input")

    # --- Cache ------------------------------------------------------------------------
    directory = cache_directory()
    require(mode(os.path.dirname(directory)) == 0o700 and mode(directory) == 0o700, "cache directories are not 700")
    require(sorted(os.listdir(directory)) == sorted([key(HOST) + ".json", name]), "unexpected cache contents")
    for entry in os.listdir(directory):
        require(mode(os.path.join(directory, entry)) == 0o600, "cache file %s is not 600" % entry)
    with open(os.path.join(directory, name), "rb") as handle:
        require(handle.read() == PNG_32, "the cached image differs from the fetched PNG")
    with open(os.path.join(directory, key(HOST) + ".json")) as handle:
        record = json.load(handle)
    require(record["version"] == 2 and record["host"] == HOST and record["status"] == "ok"
            and record["file"] == name and record["tone"] == ""
            and abs(record["fetchedAt"] - time.time()) < 60, "the cache record is wrong: %r" % record)

    # A fresh entry answers without the network, from the command line as well.
    saved_lookup, saved_connect = helper.lookup, helper.connect
    helper.lookup = helper.connect = network_forbidden
    require(run_main(HOST + "\n") == (0, ok_line), "a cache hit was not served")
    helper.lookup, helper.connect = saved_lookup, saved_connect
    if subprocess.run(["unshare", "-rn", "true"], capture_output=True).returncode == 0:
        # Without a network namespace's interfaces, a miss could only fail; the hit must still answer ok.
        result = subprocess.run(["unshare", "-rn", interpreter, "-I", "-S", "-B", HELPER_PATH, "fetch"],
                                input=(HOST + "\n").encode(), capture_output=True, timeout=10,
                                env=dict(environment, HOME=HOME, XDG_CACHE_HOME=ISOLATED["XDG_CACHE_HOME"]))
        require(result.stdout == ok_line.encode(),
                "the CLI did not serve a cache hit offline: %r" % (result,))
    else:
        print("note: unshare -rn is unavailable; the offline CLI cache-hit check was skipped")

    # TTLs: success 30 days, none 1 day, retry 10 minutes; future records are ignored.
    def answer(host, now):
        lookups.calls = []
        result = helper.run(host, now)
        return result["status"], bool(lookups.calls)

    now = time.time()
    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
    for age, network in [(0, False), (helper.SUCCESS_TTL - 1, False), (helper.SUCCESS_TTL, True),
                         (-helper.FUTURE_SKEW - 10, True)]:
        write_record(directory, HOST, "ok", now - age, name)
        require(answer(HOST, now) == ("ok", network), "ok record aged %d s: wrong network use" % age)
    # Tone analysis that fails never turns a fetched icon into none or retry.
    saved_rgba = helper.rgba_tone

    def failing_tone(*arguments, **keywords):
        raise RuntimeError("tone analysis failed")

    write_record(directory, HOST, "ok", now - helper.SUCCESS_TTL, name)
    helper.rgba_tone = failing_tone
    try:
        require(helper.run(HOST, now) == {"status": "ok", "file": name, "tone": ""},
                "a failed tone analysis lost a fetched icon")
    finally:
        helper.rgba_tone = saved_rgba
    server.reset({(HOST, "/favicon.ico"): response(404)})
    for status, ttl in (("none", helper.NONE_TTL), ("retry", helper.RETRY_TTL)):
        write_record(directory, HOST, status, now - ttl + 1)
        require(answer(HOST, now) == (status, False), "a fresh %s record touched the network" % status)
        write_record(directory, HOST, status, now - ttl)
        require(answer(HOST, now) == ("none", True), "an expired %s record was served" % status)
    server.reset({(HOST, "/favicon.ico"): response(503)})
    require(answer(HOST, now + helper.NONE_TTL) == ("retry", True), "a 503 was not stored as retry")
    require(answer(HOST, now + helper.NONE_TTL + helper.RETRY_TTL - 1) == ("retry", False), "a retry record was not reused")

    # Records and images are trusted only as private, singly linked regular files of
    # this user with matching content.
    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
    record_path = write_record(directory, HOST, "ok", now, name)
    os.chmod(record_path, 0o644)
    require(answer(HOST, now) == ("ok", True), "a 644 record was trusted")
    image_path = os.path.join(directory, name)
    os.chmod(image_path, 0o644)
    require(answer(HOST, now) == ("ok", True), "a 644 image was trusted")
    require(mode(image_path) == 0o600, "a refetched image is not private")
    alias = os.path.join(SCRATCH, "alias.json")
    os.link(write_record(directory, HOST, "ok", now, name), alias)
    require(answer(HOST, now) == ("ok", True), "a hard-linked record was trusted")
    os.unlink(alias)
    outside = os.path.join(SCRATCH, "outside.json")
    with open(outside, "w") as handle:
        json.dump({"version": 1, "host": HOST, "status": "none", "fetchedAt": now}, handle)
    os.chmod(outside, 0o600)
    os.unlink(record_path)
    os.symlink(outside, record_path)
    require(answer(HOST, now) == ("ok", True), "a symlinked record was trusted")
    require(not os.path.islink(record_path), "a symlinked record was written through")
    write_record(directory, HOST, "ok", now, name)
    with open(image_path, "r+b") as handle:
        handle.seek(40)
        handle.write(b"tampered")
    require(answer(HOST, now) == ("ok", True), "an image whose bytes changed was trusted")
    with open(image_path, "rb") as handle:
        require(handle.read() == PNG_32, "a tampered image was not replaced")

    # Directory checks: a widened mode is narrowed, a symlinked level is refused.
    os.chmod(directory, 0o755)
    require(answer(HOST, now)[0] == "ok" and mode(directory) == 0o700, "a widened cache directory was not narrowed")
    elsewhere = os.path.join(SCRATCH, "elsewhere")
    os.mkdir(elsewhere, 0o700)
    redirected = os.path.join(SCRATCH, "redirected-cache")
    os.mkdir(redirected, 0o700)
    os.symlink(elsewhere, os.path.join(redirected, "clipboard-plus"))
    os.environ["XDG_CACHE_HOME"] = redirected
    status, output = run_main(HOST + "\n")
    require((status, output) == (1, '{"status": "retry"}\n'), "a symlinked cache level was used")
    require(os.listdir(elsewhere) == [], "the helper wrote through a symlinked cache level")
    for value in ("/a//b", "/a/./b", "/a/../b"):
        os.environ["XDG_CACHE_HOME"] = value
        require(run_main(HOST + "\n") == (1, '{"status": "retry"}\n'), "a non-canonical cache path was used")
    os.environ["XDG_CACHE_HOME"] = "relative/cache"
    require(helper.cache_base() == HOME + "/.cache", "a relative XDG_CACHE_HOME was not ignored")
    os.environ["XDG_CACHE_HOME"] = ISOLATED["XDG_CACHE_HOME"]

    # Version 2 records carry the tone. Version 1 records, written before tones,
    # are upgraded in place when read: no network, the original fetchedAt kept.
    os.environ["XDG_CACHE_HOME"] = ISOLATED["XDG_CACHE_HOME"]
    directory = cache_directory()
    dark_png = tone_png(32, 32, 6, 8, octocat_like(), all_filters)
    require(helper.png_tone(dark_png) == "dark", "the dark fixture is not dark")
    upgrade = "upgrade.favicon-fixture.com"
    dark_name = "%s-%s.png" % (key(upgrade), hashlib.sha256(dark_png).hexdigest()[:16])
    dark_path = os.path.join(directory, dark_name)
    with open(dark_path, "wb") as handle:
        handle.write(dark_png)
    os.chmod(dark_path, 0o600)
    upgrade_record = os.path.join(directory, key(upgrade) + ".json")
    fetched = int(now) - 1234
    upgraded = {"version": 2, "host": upgrade, "status": "ok", "fetchedAt": fetched, "file": dark_name, "tone": "dark"}

    def read_json(path):
        with open(path) as handle:
            return json.load(handle)

    saved_lookup, saved_connect, saved_tone, saved_write = helper.lookup, helper.connect, helper.png_tone, helper.write_private
    helper.lookup = helper.connect = network_forbidden
    try:
        write_record(directory, upgrade, "ok", fetched, dark_name)
        dark_result = {"status": "ok", "file": dark_name, "tone": "dark"}
        require(helper.run(upgrade, now) == dark_result, "a version 1 record was not served with its tone")
        require(read_json(upgrade_record) == upgraded, "the version 1 record was not upgraded: %r" % read_json(upgrade_record))
        require(mode(upgrade_record) == 0o600, "the upgraded record is not private")

        def forbidden_tone(*arguments, **keywords):
            raise AssertionError("a version 2 record was decoded again")

        helper.png_tone = forbidden_tone
        require(helper.run(upgrade, now) == dark_result, "an upgraded record was not served")
        require(run_main(upgrade + "\n") == (0, '{"status": "ok", "file": "%s", "tone": "dark"}\n' % dark_name),
                "the upgraded record's line was wrong")
        helper.png_tone = saved_tone

        # A read-only or full disk still serves the hit; the record stays version 1.
        def failing_write(*arguments, **keywords):
            raise OSError(28, "No space left on device")

        write_record(directory, upgrade, "ok", fetched, dark_name)
        helper.write_private = failing_write
        require(helper.run(upgrade, now) == dark_result, "a failed upgrade lost the cache hit")
        helper.write_private = saved_write
        require(read_json(upgrade_record)["version"] == 1, "a failed upgrade changed the record")
        # Version 1 none and retry records are served as they are.
        for status in ("none", "retry"):
            write_record(directory, upgrade, status, int(now) - 100)
            require(helper.run(upgrade, now) == {"status": status}, "a version 1 %s record was not served" % status)
            require(read_json(upgrade_record)["version"] == 1, "a version 1 %s record was rewritten" % status)

        # Tone analysis that fails still serves a version 1 hit, with no tone.
        saved_rgba = helper.rgba_tone

        def failing_tone(*arguments, **keywords):
            raise RuntimeError("tone analysis failed")

        write_record(directory, upgrade, "ok", fetched, dark_name)
        helper.rgba_tone = failing_tone
        try:
            require(helper.run(upgrade, now) == dict(dark_result, tone=""), "a failed tone analysis lost the cache hit")
        finally:
            helper.rgba_tone = saved_rgba
        require(read_json(upgrade_record) == dict(upgraded, tone=""), "a failed tone analysis wrote a wrong record")

        # store() works the tone out unless the caller already knows it.
        fd = helper.open_cache()
        try:
            require(helper.store(fd, upgrade, "ok", dark_png, now) == dark_result, "store() did not compute the tone")
            require(read_json(upgrade_record) == dict(upgraded, fetchedAt=int(now)), "store() wrote a wrong record")
            require(helper.store(fd, upgrade, "ok", dark_png, now, "light")["tone"] == "light",
                    "store() ignored the caller's tone")
            require(helper.store(fd, upgrade, "none", None, now) == {"status": "none"}, "a none store was wrong")
            require(read_json(upgrade_record) == {"version": 2, "host": upgrade, "status": "none", "fetchedAt": int(now)},
                    "a none record carried a tone or file")
        finally:
            os.close(fd)
    finally:
        helper.lookup, helper.connect = saved_lookup, saved_connect
        helper.png_tone, helper.write_private = saved_tone, saved_write

    # Record shapes: tone only on ok, and only "", "dark", or "light".
    base_ok = {"host": upgrade, "status": "ok", "fetchedAt": fetched, "file": dark_name}
    base_none = {"host": upgrade, "status": "none", "fetchedAt": fetched}
    for record, accepted in [
        (dict(base_ok, version=1), True), (dict(base_none, version=1), True),
        (dict(base_ok, version=2, tone=""), True), (dict(base_ok, version=2, tone="dark"), True),
        (dict(base_ok, version=2, tone="light"), True), (dict(base_none, version=2), True),
        (dict(base_none, version=2, status="retry"), True),
        (dict(base_ok, version=2), False), (dict(base_ok, version=2, tone="blue"), False),
        (dict(base_ok, version=2, tone=None), False), (dict(base_ok, version=2, tone=1), False),
        (dict(base_none, version=2, tone=""), False), (dict(base_none, version=2, status="retry", tone="dark"), False),
        (dict(base_ok, version=1, tone="dark"), False), (dict(base_ok, version=3, tone=""), False),
        (dict(base_ok, version=True), False),
    ]:
        require((helper.parse_record(json.dumps(record).encode()) is not None) == accepted,
                "record %r was %s" % (record, "refused" if accepted else "accepted"))

    # Pruning keeps version 1 records (and their images) rather than deleting them
    # as malformed.
    legacy_ok, legacy_none = "legacy-ok.favicon-fixture.com", "legacy-none.favicon-fixture.com"
    legacy_name = "%s-%s.png" % (key(legacy_ok), hashlib.sha256(PNG_16).hexdigest()[:16])
    with open(os.path.join(directory, legacy_name), "wb") as handle:
        handle.write(PNG_16)
    os.chmod(os.path.join(directory, legacy_name), 0o600)
    write_record(directory, legacy_ok, "ok", now - 10, legacy_name)
    write_record(directory, legacy_none, "none", now - 10)
    fd = helper.open_cache()
    try:
        helper.prune(fd, now)
    finally:
        os.close(fd)
    for entry in (key(legacy_ok) + ".json", key(legacy_none) + ".json", legacy_name):
        require(os.path.exists(os.path.join(directory, entry)), "pruning removed version 1 entry %s" % entry)

    # A dark ICO bitmap fetched end to end answers with its tone.
    bitmap_host = "bitmap.favicon-fixture.com"
    lookups.table[bitmap_host] = ["127.0.0.1"]
    dark_frame = make_bmp(16, 32, lambda x, y: (0, 0, 0, 255) if (x - 7.5) ** 2 + (y - 7.5) ** 2 <= 36 else (0, 0, 0, 0))
    dark_ico = make_ico([(16, 16, 32, dark_frame)])
    bitmap_name = "%s-%s.png" % (key(bitmap_host), hashlib.sha256(helper.favicon_png(dark_ico)).hexdigest()[:16])
    server.reset({(bitmap_host, "/favicon.ico"): response(200, dark_ico)})
    require(run_main(bitmap_host + "\n") == (0, '{"status": "ok", "file": "%s", "tone": "dark"}\n' % bitmap_name),
            "a fetched dark bitmap did not answer with its tone")
    require(read_json(os.path.join(directory, key(bitmap_host) + ".json"))["tone"] == "dark",
            "a fetched dark bitmap's record has no tone")

    # Pruning: at most 500 hosts and 10 MiB, oldest fetchedAt first, plus stale temporaries.
    shutil.rmtree(directory)
    os.mkdir(directory, 0o700)
    for index in range(505):
        write_record(directory, "host%03d.favicon-fixture.com" % index, "none", now - 10000 + index)
    fd = helper.open_cache()
    try:
        helper.prune(fd, now)
    finally:
        os.close(fd)
    remaining = {entry for entry in os.listdir(directory)}
    require(len(remaining) == 500, "pruning kept %d host records" % len(remaining))
    require(all(key("host%03d.favicon-fixture.com" % index) + ".json" not in remaining for index in range(5)),
            "pruning did not remove the oldest records first")

    shutil.rmtree(directory)
    os.mkdir(directory, 0o700)
    images = []
    for index in range(45):
        host = "big%02d.favicon-fixture.com" % index
        image = "%s-%016x.png" % (key(host), index)
        with open(os.path.join(directory, image), "wb") as handle:
            handle.write(b"\0" * (250 * 1024))
        os.chmod(os.path.join(directory, image), 0o600)
        write_record(directory, host, "ok", now - 1000 + index, image)
        images.append((host, image))
    stale_temp = os.path.join(directory, ".tmp-1-0123456789abcdef")
    fresh_temp = os.path.join(directory, ".tmp-2-0123456789abcdef")
    old_orphan = os.path.join(directory, key("orphan-old") + "-0000000000000000.png")
    new_orphan = os.path.join(directory, key("orphan-new") + "-0000000000000000.png")
    unrelated = os.path.join(directory, "notes.txt")
    corrupt = os.path.join(directory, key("corrupt") + ".json")
    for path in (stale_temp, fresh_temp, old_orphan, new_orphan, unrelated, corrupt):
        with open(path, "wb") as handle:
            handle.write(b"{")
        os.chmod(path, 0o600)
    for path in (stale_temp, old_orphan):
        os.utime(path, (now - 3600, now - 3600))
    for _, image in images:
        os.utime(os.path.join(directory, image), (now - 3600, now - 3600))
    server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
    require(helper.run(HOST, now) == {"status": "ok", "file": name, "tone": ""}, "a fetch during pruning failed")
    entries = set(os.listdir(directory))
    total = sum(os.path.getsize(os.path.join(directory, entry)) for entry in entries
                if helper.RECORD_NAME.match(entry) or helper.IMAGE_NAME.match(entry))
    require(total <= helper.MAX_CACHE_BYTES, "the cache holds %d bytes after pruning" % total)
    require(key(HOST) + ".json" in entries and name in entries, "pruning removed the newest entry")
    kept = [index for index, (host, image) in enumerate(images) if key(host) + ".json" in entries]
    require(kept and kept == list(range(45 - len(kept), 45)), "pruning did not remove the oldest hosts first")
    for index, (host, image) in enumerate(images):
        require((image in entries) == (index in kept), "pruning left an image without its record or vice versa")
    require(stale_temp.rsplit("/", 1)[1] not in entries and fresh_temp.rsplit("/", 1)[1] in entries,
            "stale temporary files were not cleaned up correctly")
    require(old_orphan.rsplit("/", 1)[1] not in entries and new_orphan.rsplit("/", 1)[1] in entries,
            "unreferenced images were not cleaned up correctly")
    require("notes.txt" in entries, "pruning removed a file it does not own")
    require(corrupt.rsplit("/", 1)[1] not in entries, "pruning kept a corrupt record")

    # The remaining cache regressions run on a disk-backed directory: on Btrfs a
    # directory descriptor lists only the entries that existed when it was opened,
    # which tmpfs does not reproduce. /var/tmp is disk-backed by convention;
    # CLIPBOARD_PLUS_TEST_DISK_DIR overrides it.
    disk_parent = os.environ.get("CLIPBOARD_PLUS_TEST_DISK_DIR") or "/var/tmp"
    disk = tempfile.mkdtemp(prefix="clipboard-plus-favicon-disk.", dir=disk_parent)
    try:
        os.environ["XDG_CACHE_HOME"] = disk
        disk_kind = filesystem_type(disk)
        directory = cache_directory()

        # A 30-day refresh that fetches the same image again: the old image is
        # reused, the record is renamed in, and neither may be pruned as an orphan.
        server.reset({(HOST, "/favicon.ico"): response(200, PNG_32)})
        require(helper.run(HOST, now - helper.SUCCESS_TTL - 10)["status"] == "ok", "seeding the disk cache failed")
        image_path = os.path.join(directory, name)
        os.utime(image_path, (now - helper.SUCCESS_TTL, now - helper.SUCCESS_TTL))
        require(helper.run(HOST, now) == {"status": "ok", "file": name, "tone": ""}, "the 30-day refresh failed")
        require(os.path.exists(image_path), "a refreshed favicon's reused image was pruned (%s)" % disk_kind)
        with open(os.path.join(directory, key(HOST) + ".json")) as handle:
            require(json.load(handle)["fetchedAt"] == int(now), "the refreshed record is missing")
        require(helper.run(HOST, now + 1) == {"status": "ok", "file": name, "tone": ""},
                "the refreshed entry is not a cache hit")

        # A burst of fresh fetches never holds more than 10 MiB: images of records
        # evicted now go at once (no backdated times), while an image with no record
        # at all keeps its grace period.
        loose = os.path.join(directory, key("loose") + "-0000000000000000.png")
        with open(loose, "wb") as handle:
            handle.write(b"\0" * 1024)
        os.chmod(loose, 0o600)
        big = padded_png(250 * 1024)
        fd = helper.open_cache()
        try:
            for index in range(45):
                helper.store(fd, "burst%02d.favicon-fixture.com" % index, "ok", big, time.time() + index)
                total = sum(os.path.getsize(os.path.join(directory, entry)) for entry in os.listdir(directory)
                            if helper.RECORD_NAME.match(entry) or helper.IMAGE_NAME.match(entry))
                require(total <= helper.MAX_CACHE_BYTES + 1024,
                        "a burst of fetches held %d bytes after store %d" % (total, index))
        finally:
            os.close(fd)
        entries = set(os.listdir(directory))
        require(os.path.basename(loose) in entries, "an image with no record lost its grace period")
        records = [entry for entry in entries if helper.RECORD_NAME.match(entry)]
        referenced = set()
        for entry in records:
            with open(os.path.join(directory, entry)) as handle:
                referenced.add(json.load(handle).get("file"))
        stray = [entry for entry in entries if helper.IMAGE_NAME.match(entry)
                 and entry not in referenced and entry != os.path.basename(loose)]
        require(not stray, "evicted records left %d images behind" % len(stray))
        require(key("burst44.favicon-fixture.com") + ".json" in entries and key("burst00.favicon-fixture.com") + ".json" not in entries,
                "the burst did not keep the newest hosts")
        print("note: disk-backed cache regressions ran on %s (%s)" % (disk_kind, disk_parent))
    finally:
        os.environ["XDG_CACHE_HOME"] = ISOLATED["XDG_CACHE_HOME"]
        shutil.rmtree(disk, ignore_errors=True)
finally:
    try:
        socket.socket.connect = real_socket_connect
    except NameError:
        pass
    try:
        server.close()
    except NameError:
        pass
    shutil.rmtree(SCRATCH, ignore_errors=True)

print("Favicon helper regressions passed.")
