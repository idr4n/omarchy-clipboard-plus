# Framed layout and pinned entries

Status: slice 1 (layout) committed 2026-11-26, review fixes committed 2026-11-27;
slice 2 (pins, renaming) committed 2026-11-27.
Last updated: 2026-11-27
Branch: `feat/layout-and-pins`

## What

Two separately committed slices:

1. **Framed layout.** Restyle the normal view after the user's reference
   screenshot (layout only; fonts stay theme fonts): a filled search field with
   inline filter pills, a count header, circular row avatars, row ordinals, and a
   framed preview card. Inner corner radii follow the window's corners.
2. **Pinned entries.** Pins that survive the stock 500-entry limit and *Clear
   history*, shown as a section at the top of the list, with custom names.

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

## Verification

`omarchy plugin validate .`, `qmllint -I "$OMARCHY_PATH/shell" Clipboard.qml`,
`node tests/clipboard-history.js`, `bash tests/clipboard-files.sh`, plus model
tests for new pure functions and an isolated-HOME visual capture with sample
history (never personal clipboard data). Check square (R = 0) and rounded
(e.g. R = 8 and R = 24) windows.
