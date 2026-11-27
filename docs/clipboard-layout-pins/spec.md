# Framed layout and pinned entries

Status: slice 1 (layout) committed 2026-11-26, review fixes committed 2026-11-27;
slice 2 (pins, renaming) and slice 3 (link favicons) committed 2026-11-27.
Last updated: 2026-11-27
Branch: `feat/layout-and-pins`

## What

Separately committed slices:

1. **Framed layout.** Restyle the normal view after the user's reference
   screenshot (layout only; fonts stay theme fonts): a filled search field with
   inline filter pills, a count header, circular row avatars, row ordinals, and a
   framed preview card. Inner corner radii follow the window's corners.
2. **Pinned entries.** Pins that survive the stock 500-entry limit and *Clear
   history*, shown as a section at the top of the list, with custom names.
3. **Link favicons.** Link rows and the preview card show the site's favicon.

Everything in [the discovery spec](../clipboard-discovery/spec.md) under
"Isolation and compatibility" still applies: stock history/capture ownership,
original payloads and disk indices, bounded loading, security limits, smooth
unsnapped scrolling, unchanged card width, and row-fitting adaptive height.

## Corner rule (both slices)

`Style.cornerRadius` mirrors Hyprland's `decoration:rounding` (currently 0 on the
user's machine). The outer card keeps `root.cornerRadius`. Every surface nested one
level inside the card (search field, selected row, preview frame, Actions card,
expanded/editor frames, count/section chips) uses

```
innerRadius = R > 0 ? max(R - P, round(R * 0.6)) : 0
```

where `R = root.cornerRadius` and `P = root.contentMargin`. Surfaces nested inside
those (filter pills inside the search field) use `min(height / 2, innerRadius)`.
A square window therefore yields square frames; avatars are the only exception and
are always full circles.

## Slice 1 — framed layout

- **Search field.** Replace the bare search text and the separate pill row with
  one filled field (`Util.alpha(foreground, ~0.055)` fill, `innerRadius`): a search
  glyph, the query/placeholder text, and the five filter pills right-aligned
  inside it. The active pill is filled with the selected colors. Typing,
  `Ctrl+1–5`, `Ctrl+T`, and pointer clicks behave exactly as today. If pills
  overflow, the query text elides first; pills keep their horizontal-flick
  fallback and `ensureActiveFilterVisible`.
- **Gap.** A wider gap (`searchGap`, 22 theme-scaled pixels) separates the
  search field from the count caption and preview card, as in the reference.
- **Count header.** A small, letter-spaced, muted caption above the list:
  `N ENTRIES` where N is the full match count (not capped by `displayLimit`);
  `60 OF 85 ENTRIES` when the display is capped. Computed from prepared rows,
  not by recounting payloads per keystroke.
- **Rows.** Circular avatars (`radius: width / 2`): type glyph on a tinted circle;
  color entries fill the whole circle (checkerboard for alpha still works);
  image thumbnails are center-cropped (`PreserveAspectCrop`) and clipped to the
  circle. This supersedes the earlier uncropped/3-pixel-inset thumbnail rule.
  The selected row uses `selectedBackground`/`selectedText` with `innerRadius`.
  A muted two-digit ordinal (`01`, `02`, …, display position) sits right-aligned
  in a fixed trailing column; titles elide before it.
- **Preview frame.** Remove the vertical divider. The preview pane becomes a card
  with its own subtle fill (and optional theme border at low alpha), `innerRadius`,
  and internal padding: a letter-spaced caption header `TYPE · i OF n`
  (selected display position of the match count), centered content (text, image,
  color preview as today), and the row subtitle as muted details at the bottom.
  Results and preview keep equal widths.
- **Kept.** Footer shortcut hints and the Actions button; empty-state view;
  expanded preview, editor, Actions menu, and confirmation dialog behavior.
  Recompute `listChromeHeight` from the actual new controls so adaptive height
  stays exact.

## Slice 2 — pinned entries

- **Storage.** Clipboard Plus's own file
  `~/.local/state/omarchy/clipboard-plus-pins.json`, never the stock history file
  (the stock plugin trims to 500 entries and normalizes entries on write). Each pin
  stores a full validated copy of the entry plus `pinnedAt`. Pinned images are
  copied into `~/.local/state/omarchy/clipboard-plus-pins/` (content-hash name) so
  stock image cleanup cannot break them. Same validation and size limits as
  history; cap at 50 pins; write atomically.
  Pins jobs (write, pin image, unpin image) run as the leader of their own
  process group and carry a random per-job token in their environment. On a
  timeout the overlay runs `stop-group PID TOKEN`, which signals the group (TERM,
  then KILL after 2 seconds) only while a member carries that token, and returns
  once none does; then it re-reads the pins file before any cleanup, and releases
  an image copy only if that re-read succeeds and no pin references it. A write
  sweeps this user's stale (over a minute old) staging files.
- **Display.** In every filter and search, matching pins come first under a
  `PINNED · n` caption, then `RECENT · n`. History rows whose entry key matches a
  pin are hidden from Recent (pasting a pin re-adds it to stock history). Newest
  pin first. No separate Pinned filter pill; `Ctrl+1–5` keep their meaning.
- **Icon.** Hugeicons `PinIcon` (stroke-rounded, MIT; same library as Heykeru) from `Icons.js`,
  drawn as vector paths, no emoji. Pinned rows show it in the trailing column instead of the
  ordinal; on hover an unpinned row shows it dimmed and it is clickable.
- **Controls.** `Ctrl+P` toggles the pin on the selected row; the footer hints
  gain `Ctrl+P pin` (before `Enter paste`). *Pin* / *Unpin* lead
  the `Ctrl+.` Actions menu. `Delete` on a pinned row asks for confirmation and
  unpins (and removes the history copy, if any). *Clear history* keeps pins and
  says so in its confirmation. Paste/copy/open/edit act on the pin's stored
  payload.
- **Custom names.** A pin can carry a `name` (trimmed, single line, control
  characters removed, at most 120 characters). The name replaces the row title;
  the subtitle keeps the type details, and search matches the name as well as the
  content. Renaming never changes the payload. `F2` or *Rename pin…* (Actions,
  showing `F2`) turns the selected pinned row's title into an inline text field
  prefilled and fully selected: `Enter` saves, `Escape` cancels, and an empty name
  restores the default title. While renaming, keys go to the field, not the
  search. For unpinned entries the Actions menu also offers *Pin with name…*,
  which pins and opens the rename field at once.
- **Later, not in this slice.** Reordering pins; `Alt+1–9` quick paste.

## Slice 3 — link favicons

The user asked for link page previews on 2026-11-26. After the design review
showed how much a full page fetch needs (HTML parsing, redirects, secret and
single-use URLs, DNS rebinding, image bombs), the user chose favicons only. A
favicon request sends just the host to that host, never the copied path, query,
or fragment, so secret and single-use links are not exposed. This is still the
plugin's first network feature; the README's "no network requests" statements
change to describe exactly these rules, including that showing a link row tells
that host (through DNS, TLS, and the request) that its name was copied. A second
design review (2026-11-26) shaped the rules below.

- **Where.** Link rows' round avatars show the site's favicon centered on the
  tinted circle instead of the link icon; the preview card shows it larger next to
  the host. Until it loads, or if it fails, the link icon stays. Nothing else
  changes; paste, copy, open, and edit use the original text.
- **Which links.** Only explicit `http://` / `https://` URLs whose host is an ASCII
  DNS name (Punycode `xn--` labels allowed; other non-ASCII hosts skipped), on the
  default port or an explicit `:443`/`:80`. Strip one trailing dot, lowercase.
  Never bare domains (`README.md`, `module.py`, and `os.path` parse as domains and
  `.md`/`.py` are real TLDs), IP literals, userinfo, single-label hosts, or
  special-use suffixes: `localhost`, `.localhost`, `.local`, `.localdomain`,
  `.internal`, `.intranet`, `.lan`, `.home`, `.corp`, `.private`, `.home.arpa`,
  `.arpa`, `.onion`, `.test`, `.example`, `.invalid`.
- **Request.** Always `GET https://<host>/favicon.ico` on port 443, even when the
  copied link was `http://` (no cleartext, so no on-path tampering or cache
  poisoning). TLS through `ssl.create_default_context()` (system CAs, hostname
  check, TLS 1.2+). No `Cookie`, `Authorization`, or `Referer`; a generic user
  agent; `Accept-Encoding: identity` (refuse encoded bodies); proxies from the
  environment ignored. Only HTTP 200 with a body of at most 256 KiB; headers
  bounded.
- **Addresses.** Resolve the host, then refuse it if *any* returned address fails
  a strict global-unicast test: unwrap IPv4-mapped IPv6; reject NAT64
  (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), Teredo (`2001::/32`),
  CGNAT (`100.64.0.0/10`); require `is_global` and none of multicast, private,
  loopback, link-local, reserved, unspecified. The rooted name (`host.`) is
  resolved, so resolver search domains never apply. Connect to a validated address
  directly (TLS with `server_hostname` set to the host, explicit `Host` header),
  so there is no second DNS lookup to rebind.
- **Redirects.** Handled manually with `http.client` (never `urllib` automatic
  redirects): at most 2, only 301/302/303/307/308, `Location` at most 2048
  characters with no control characters, `https` on port 443 only, and each hop
  re-runs every host and address rule above with a fresh, pinned connection.
- **Deadline.** One monotonic 3-second deadline: DNS runs in a worker thread
  that is abandoned at the deadline; every connect, handshake, header read, and
  body chunk gets the remaining time; `signal.alarm(4)` is a hard backstop inside
  the helper, and a QML watchdog kills it at 5 seconds or when the overlay closes.
- **Image checks.** The helper only ever stores PNG files, so Quickshell decodes
  nothing else from the network:
  - PNG: signature plus `IHDR` width and height each 1–512.
  - ICO: parse the directory strictly (at most 16 entries, every entry bounds-
    checked inside the body after the directory, no two entries overlapping). Use
    the largest embedded PNG frame that passes the PNG check. Otherwise use the
    largest uncompressed BMP frame (`BITMAPINFOHEADER` size 40, `BI_RGB`, 1, 4, 8,
    24, or 32 bits (paletted and true colour), 1–256 pixels square, at least the
    pixel rows plus AND mask, trailing padding ignored) transcoded to PNG in pure
    Python (`struct` + `zlib`). Frame headers are checked first and only the best
    candidate is decoded (the next one only if it fails).
  - Anything else (GIF, JPEG, SVG, WebP, compressed BMP, other ICO frames):
    treated as "no favicon".
- **Tone.** Favicons have one variant per site, so a dark silhouette on
  transparency (GitHub's octocat) vanishes on a dark theme and a light one on a
  light theme. When an icon is stored, the helper gives it a tone, `dark`,
  `light`, or `""`, and never rejects or delays an icon over it: any failure gives
  `""`.
  - Pixels: a bitmap frame's RGBA is reused; a PNG is decoded in pure Python
    (every colour type and bit depth, `PLTE`, `tRNS`, all five filters; chunk
    bounds and CRCs checked; inflated output capped at the exact expected size).
    Adam7 PNGs get `""`. Decoding stops after 0.5 s, or earlier so that it ends
    0.5 s before the 4-second backstop.
  - Metrics, with WCAG relative luminance `L` on linear sRGB: the share of edge
    pixels with alpha below 128; then, on a grid of real pixels (stride
    `width // 128`, never a box downscale, which erases thin strokes), the
    alpha-weighted mean `L` and the shares that are bright (`L ≥ 0.25`), dark
    (`L ≤ 0.20`), or vivid (linear chroma `max − min ≥ 0.5`). Pixels with alpha
    of at least 128 count; if they cover under 1% of the grid, those with alpha
    32–127 count instead.
  - Rules, in order: an edge under 5% transparent with coverage of at least 92%
    is the icon's own square, `""`; 8% or more vivid is colourful, `""`; mean
    `L ≤ 0.08` with under 3% bright is `dark`; mean `L ≥ 0.60` with under 3% dark
    is `light`; anything else `""`.
- **Plate.** Clipboard.qml puts a `dark` or `light` favicon on a contrasting disc
  only where the surface under it would hide it: WCAG contrast below 3 between
  the surface and `L = 0.02` (dark) or `L = 0.80` (light). The surface is the
  avatar's tint over the opaque card colour (`menu.background` without its alpha,
  else the theme background), over the selection on the selected row, or the
  preview pane's tint. The disc is the text colour, else the card colour, when it
  contrasts with the icon, else a neutral (`#f0f0f0` or `#1c1c1e`), at 90%
  opacity, and never the accent. It is about 70% of the row avatar with the
  favicon at its usual size; in the preview it fills the 32-pixel frame and the
  favicon is inset to about 68%. Plates follow theme and selection changes live.
- **Helper.** A new `ClipboardFavicon.py`, run like `ClipboardCopy.py` with the
  system Python (`-I -S -B`, standard library only). The normalized host arrives
  on stdin; argv holds fixed flags. It prints one JSON line:
  `{"status": "ok", "file": "<basename>", "tone": "<tone>"}`, `{"status": "none"}` (definitive:
  404/410, not an image, refused host or address), or `{"status": "retry"}`
  (network, DNS, TLS, timeout). It refreshes the cache itself.
- **Cache.** `$XDG_CACHE_HOME/clipboard-plus/favicons/` (absolute
  `XDG_CACHE_HOME`, else `$HOME/.cache`). Create and open each directory with
  `O_DIRECTORY|O_NOFOLLOW`, require the user as owner, mode 700; work through the
  directory descriptor; files 600, written atomically. Per host
  `<sha256(host)>.json` holds the status, `fetchedAt`, and for ok the image
  basename `<sha256(host)>-<first 16 hex of sha256(png)>.png` (content-addressed,
  so Qt's image cache never shows a stale icon and hosts never share a file) and
  the tone (record version 2). Version 1 records, written before tones, stay
  valid: an ok one gets its tone from the stored image when it is next read and is
  rewritten as version 2 with its original `fetchedAt`, without the network; if
  that write fails, the hit is still served. TTLs:
  success 30 days, definitive "none" 1 day, "retry" 10 minutes. Prune when
  writing: at most 500 hosts (negative entries included) and 10 MiB, oldest
  `fetchedAt` first, plus stale temp files; images of evicted records go at once,
  and only images with no record get a one-minute grace. The listing uses a
  freshly opened directory descriptor (on Btrfs an older one misses entries
  renamed in since it was opened). QML validates the returned basename
  (`^[0-9a-f]{64}-[0-9a-f]{16}\.png$`) and directory before binding
  `Image.source`, and binds `sourceSize`.
- **Queue.** QML keeps a host → file and tone map for the session, so scrolling and
  filtering never respawn the helper. Requests come only from link rows actually
  inside the visible list area (not cache-buffer delegates), deduplicated by
  host, at most 20 queued, one helper at a time; closing the overlay stops the
  helper and clears the queue.

## Verification

Slice 3 adds Python tests for host eligibility and normalization, address
refusal (including mapped, NAT64, 6to4, Teredo, CGNAT, and mixed results),
redirect rules, the deadline, size limits, PNG/ICO validation and BMP-to-PNG
transcoding, the PNG decoder and tone rules, the JSON protocol, and cache
permissions, TTLs, pruning, and the version 1 upgrade. Model tests cover the
plate rule across dark, light, and translucent themes and selections. They
use local fixtures and a loopback TLS test server, with the address check and CA
overridden only inside the test. No test contacts the internet.

`omarchy plugin validate .`, `qmllint -I "$OMARCHY_PATH/shell" Clipboard.qml`,
`node tests/clipboard-history.js`, `bash tests/clipboard-files.sh`, plus model
tests for new pure functions and an isolated-HOME visual capture with sample
history (never personal clipboard data). Check square (R = 0) and rounded
(e.g. R = 8 and R = 24) windows.
