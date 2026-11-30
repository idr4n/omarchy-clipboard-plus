# Clipboard Plus

A keyboard-first clipboard history overlay for Omarchy Quattro. Search and filter
entries, preview text and images, and use contextual actions to transform text,
work with colors, or edit an image without changing the original.

![Clipboard Plus cover: the title, a short tagline, and the Ctrl+P, Ctrl+L, and Ctrl+. shortcuts beside the overlay showing the Work list with a sunset image selected](preview.png)

Clipboard Plus is a UI companion to Omarchy's built-in `omarchy.clipboard`
plugin. It reads the same resident history and uses Omarchy's clipboard
helpers, so it does not start another `wl-paste` watcher or Quickshell process.

## Features

- Search clipboard history by typing
- Navigate with the arrow keys or `Ctrl+J` / `Ctrl+K`
- Filter all entries, text, standalone links, images, or detected CSS colors
- Preview long text, images, and detected colors without leaving the overlay
- Scan two-line rows with type icons, small color swatches, and image thumbnails
- See link domains, word/line counts, file counts/directories, and image MIME types
- Edit, trim, deduplicate, sort, or change the case of text in a preview-first draft
- Find contextual actions with `Ctrl+.` without changing the clipboard-history query
- Copy colors as HEX, RGB(A), or HSL(A), or pick a screen color into a draft
- Save an image copy or annotate it in Omasnap without touching the original
- Pin up to 50 entries, with optional names, so they survive history limits and clearing
- Keep named lists like pinboards, with up to 100 items in each of 100 lists, across history limits and clearing
- Paste, copy, open, remove, or clear history entries from the keyboard
- Follow the active Omarchy theme through the shell's shared UI components

## Overview

![Clipboard Plus with named pins above recent history, site favicons on link rows, and an image entry previewed](preview-overview.png)

![Clipboard Plus in a light theme with a pinned color previewed](preview-light.png)

![Clipboard Plus open over an Omarchy desktop](preview-desktop.png)

## Row details

The result list and preview keep equal width, and the overlay retains its original
width. Height fits the largest complete row count under the theme-scaled 640-pixel
ceiling and available logical screen height, including the actual controls,
padding, borders, and row gaps. Queries, result counts, and scrolling do not resize
the popup. If even one row plus its controls cannot fit, the screen-height cap wins.

Smooth wheel/touchpad scrolling is unchanged, without row stepping or snapping.
The viewport fits whole rows, but partial rows can still appear at intermediate
scroll offsets.

The search field holds the query and the filter pills; a caption above the list
shows the full match count (`60 OF 85 ENTRIES` when the display is capped). Rows
show a circular avatar (a type icon, the color itself, or a center-cropped image
thumbnail) and their display position. The preview sits in its own card with a
`TYPE · i OF n` caption and the row details at the bottom. Frames inside the card
follow the window's corner rounding, so a square window keeps square frames.

A theme can give the card and the Actions window a soft drop shadow by setting
`shadow = 1` in its `shell.menu.toml`. Omarchy has no shadow setting of its own,
so themes that leave the key out, including every stock theme, stay flat.

Subtitles show full word/line counts for retained text and colors, file counts
and a shared directory when available, link domains, or image MIME. Words are whitespace-delimited;
line counts include an empty final line after a trailing line break. Counts are
computed when history changes, not from the shortened preview or on each search.
Oversized placeholders have no word/line counts. App names, copy ages, and unknown
image dimensions are not guessed.

## Filters and links

Compact All, Text, Links, Images, and Colors pills sit inside the search field. Click a pill
to change category without clearing the query or losing keyboard navigation.
`Ctrl+T` cycles through that order; `Ctrl+Shift+T` cycles backward.
`Ctrl+1` / `2` / `3` / `4` / `5` select All / Text / Links / Images / Colors.

Links recognizes complete, trimmed `http://` and `https://` URLs and bare domains
such as `example.com/docs`, up to 8,192 code units. The subtitle shows the host
without user information or a port. URLs embedded in prose, multiple links in
one entry, and incomplete or unsafe values remain Text. Recognized links are
excluded from Text; image URLs remain Links, not local image previews.

Classification makes no network requests. Copy, paste, and edit retain the original clipboard value.

### Link favicons

A whole Markdown link such as `[Guide](https://example.org/docs)` uses the
label as its name when first saved to a list or pinned. Copy and paste keep
the Markdown, while `Alt+Enter` and *Open in browser* use the URL. A bare
domain in a Markdown link opens with `https://`. The 8,192-code-unit limit
includes that prefix.

Link rows show the site's favicon on their round avatar, and the preview card
shows it larger next to the host. Until it loads, or when a site has none, the
link icon stays. This is Clipboard Plus's only network feature, and it follows
fixed rules:

- Only explicit `http://` and `https://` URLs on the default port or an explicit
  `:443`/`:80` qualify, and only when the host is an ASCII DNS name (Punycode
  allowed). Bare domains such as `example.com/docs` or `README.md`, IP addresses,
  URLs with user information, single-label hosts, and special-use names
  (`localhost`, `.local`, `.lan`, `.home`, `.internal`, `.corp`, `.home.arpa`,
  `.onion`, `.test`, `.example`, `.invalid`, and similar) are never contacted.
- The first request is `GET https://<copied-host>/favicon.ico` on port 443,
  even for an `http://` link. The copied path, query, and fragment are never
  sent. Requests carry no cookies, credentials, or referer, use a generic user
  agent, ignore proxy settings, and verify TLS against the system CAs.
- **Displaying a link row tells that host, through DNS, TLS, and the request,
  that its name was copied.** Only rows actually scrolled into view are
  requested, one at a time.
- Hosts that resolve to any private, loopback, link-local, CGNAT, NAT64, 6to4,
  Teredo, or otherwise non-global address are refused. At most two HTTPS
  redirects on port 443 may lead to another public host. Each redirect is
  checked again in full. Each fetch ends after 3 seconds, and responses over
  256 KiB are refused.
- A PNG is kept as received after checking its signature, 13-byte IHDR header,
  header checksum, and dimensions (1–512 pixels per side). For ICO files, the
  helper checks the frame directory and prefers the largest embedded PNG by area
  that passes those checks. Otherwise it decodes a supported bitmap frame to
  PNG, preferring larger frames and then higher bit depth. Other formats count
  as no favicon.

A favicon that is a single dark or light shape on transparency, such as GitHub's
black octocat, gets a contrasting disc behind it when the theme would otherwise
hide it. Colorful icons and icons with their own background stay as they are.

Favicons are cached privately (directory 700, files 600) in
`$XDG_CACHE_HOME/clipboard-plus/favicons/` (`~/.cache/clipboard-plus/favicons/`
by default) for 30 days; a missing favicon is remembered for a day and a network
failure for 10 minutes. Cache records keep host names, including failed lookups,
until evicted or the cache folder is deleted, even after clearing clipboard
history. The cache holds at most 500 hosts and 10 MiB, and deleting the folder
is always safe.

## Color formats

The Colors filter recognizes whole color values, including:

- `#RGB`, `#RGBA`, `#RRGGBB`, and `#RRGGBBAA` (CSS alpha-last order);
- six- or eight-digit hex without `#`;
- `rgb()` / `rgba()` with numeric or percentage channels, comma notation, or
  modern space/slash notation such as `rgb(100% 0% 0% / 50%)`; and
- `hsl()` / `hsla()` with percentage saturation/lightness and degree, radian,
  gradian, or turn hues, such as `hsla(.5turn 100% 50% / 25%)`.

Compact and expanded color previews show normalized hex, RGB(A), and HSL(A)
values. Transparent colors render over a checkerboard. Copying, pasting, and
editing preserve the original expression rather than using the normalized label.

Malformed values, out-of-range components, and color expressions embedded in
prose remain text. Named colors, CSS variables, and advanced color spaces such
as `oklch()` are not recognized. Legacy comma-separated RGB channels must be
all numeric or all percentages; modern space notation permits mixed channels.

## Requirements

- Omarchy Quattro
- The built-in `omarchy.clipboard` plugin enabled, which is the Omarchy default
- Omarchy's standard clipboard history and helper commands

No extra packages or persistent background services are required. Screen color
picking uses Omarchy's bundled `hyprpicker`; image editing uses its bundled
Omasnap annotator. Image saving, image pinning, and link favicons use the system Python 3
standard library.

## Install

```sh
omarchy plugin add https://github.com/idr4n/omarchy-clipboard-plus.git --enable
```

Clipboard Plus is an overlay and does not install a keybinding. To place it on
`SUPER+CTRL+V` while retaining the stock clipboard on
`SUPER+CTRL+SHIFT+V`, add this to `~/.config/hypr/bindings.lua`:

```lua
hl.unbind("SUPER + CTRL + V")
o.bind(
  "SUPER + CTRL + V",
  "Clipboard Plus",
  "omarchy-shell shell toggle io.github.idr4n.clipboard-plus"
)
o.bind(
  "SUPER + CTRL + SHIFT + V",
  "Clipboard",
  "omarchy-shell shell toggle omarchy.clipboard"
)
```

Apply and validate the binding:

```sh
hyprctl reload
hyprctl configerrors
```

The overlay intentionally uses Omarchy's `omarchy-clipboard` layer-shell
namespace so the stock no-animation rule also applies to Clipboard Plus. The
plugin IDs remain separate; this only shares the compositor rule.

## Pins

Press `Ctrl+P`, or click the pin that appears at the end of a row on hover, to pin
the selected entry. Matching pins stay first on the Clipboard tab under
`PINNED · n`. Their history copies are hidden, and Recent numbering starts at
`01`. Pins are newest first. At 50 pins, unpin an entry to make room.

Pins and lists share Clipboard Plus's own `~/.local/share/io.github.idr4n.clipboard-plus/saved-items.json`
(mode 600), so both survive the stock 500-entry limit and *Clear history*.
A saved image gets a private copy named by the SHA-256 of its bytes in
`images/` beside that file (mode 700). The copy is released
when the last saved item using it is removed. A copied `file://` image stays a plain text
entry. Oversized text placeholders cannot be pinned because their contents are
not retained.

Paste, copy, open, edit, and the Actions menu use the pin's stored payload, even
after the entry has left history. Pinned text reaches the clipboard through `wl-copy`
on standard input, never in a process argument; pasting it re-adds it to the stock
history as any copy does. Opening pinned text that is not a link writes it to a
private file in `${XDG_STATE_HOME:-~/.local/state}/omarchy/clipboard-open/`, the same
directory the stock opener uses, and those files persist afterwards just like the
stock helper's; delete them when you no longer need them.

Press `F2`, or choose *Rename pin…* in Actions, to name a pin: the title becomes a
field with the current title selected. `Enter` saves, `Escape` cancels, and an empty
name (or the default title) restores the default. Names are a single line of at most
120 characters, and search matches them as well as the content. A named pin or
list item shows its name above the preview, including in expanded view. Click
the preview title to rename it. *Pin with name…*
pins an entry and opens the field at once. `Ctrl+P` on a pinned row unpins it;
`Delete` asks first, then unpins and also removes the entry's history copy when
history can be written.

## Lists

Save entries together in named lists. Once a list exists, the caption above the
results shows Clipboard followed by the lists in their saved order. New lists
appear at the end. Click `+` to create one. Click a tab or cycle with `Tab` /
`Shift+Tab`. Opening the overlay always starts on Clipboard. Switching tabs
keeps the query and type filter.

![The Work list tab with a saved image, link, color, and text; the selected color shows its name, Brand blue, as the preview title and its Work and Design list chips](preview-lists.png)

Press `Ctrl+Shift+L`, choose *All lists…* in Actions, or click the folder after
`+` to see Clipboard and every list with their item counts. The check marks the
current tab. Type to find a tab, then press `Enter` or click to open it. With
the search field empty, `Alt+Up` / `Alt+Down` or `Alt+K` / `Alt+J` moves
the highlighted list one tab at a time. `F2` renames a list and `Delete` asks
before deleting it. Both return to the same search. Choose *New list…* or type
a new name and choose *Create* to open a new empty list.

![The All lists card with Clipboard and the Work, SSH, Design, and Reading lists, their item counts, a check on the current Work tab, and a New list row](preview-all-lists.png)

Press `Ctrl+L` on an entry or in its expanded preview to open *Save to list*.
Type to fuzzy-match a list. A check marks each current membership. `Enter`
adds the entry and opens the list with the item selected if it matches the
current search and filter. On a checked list, `Enter` removes the entry and
closes the picker. `Shift+Enter` toggles and keeps
it open. Removing the last list of an unpinned item means it is no longer saved:
on the Clipboard tab the picker stays open on the entry's history copy if there
is one, and otherwise it closes. To move an item between lists, add the new list
before removing the old one. To create a list and save the entry in one step,
type a new name and
choose *Create “name” and add*. Saving an image uses the same private copy as
pinning. Oversized text placeholders cannot be saved. The preview's membership
chips show which lists contain the entry. Click a chip or its `+` to open the picker.

Inside a list, search and type filters apply to its items, newest added first.
Paste, copy, open, preview, and edit use the saved payload even after it leaves
history. Editing opens a new draft. `Ctrl+P` toggles the pin while keeping list
membership. `F2` renames the item everywhere. `Delete` asks before removing it
from this list only. `Shift+Delete` does nothing inside a list. An empty list shows
how to add entries. When a query or filter has no matches, the empty view names the list.

In Actions, choose *New list…* on Clipboard, or *Rename list…* / *Delete list…*
inside a list. Deleting a list asks for confirmation and keeps items that are
pinned or in other lists. List names are single-line, 1–40 characters after
trimming, unique ignoring case. The name `Clipboard` is reserved.

| Limit | Maximum |
| --- | ---: |
| Lists | 100 |
| Items per list | 100 |
| Pins | 50 |
| Unique saved items across pins and lists | 1,000 |
| List name | 40 characters |
| Item name | 120 characters |

On the Clipboard tab, typing a query shows matching saved items under `PINNED`
and then `LISTS`, followed by `RECENT`. An item in several lists appears once.
Its subtitle ends with the first list name and the number of additional lists,
such as `Work +1`. Recent hides the history copies of the saved items shown
above it. Clearing the query returns to pins and recent history.

The shared `saved-items.json` file uses `version: 2`. Clipboard Plus can also
read version 1 pins. After the move to the data folder, versions before 1.3.0
look in the old location. Upgrading again makes the saved pins and lists visible.

A missing file means no pins or lists. If the file is invalid, empty, oversized,
or unreadable, the footer reports the error and changes to pins and lists are
disabled until the file is fixed. The file is preserved and history still works.
`Ctrl+R` reloads all three. *Clear history* keeps every pin and list. Its
confirmation counts pinned entries and unique list items, counting each item once.

## Sync between machines

To share pins, lists and their images, update Clipboard Plus on every machine and
open it once. It moves existing saved items into
`~/.local/share/io.github.idr4n.clipboard-plus/` and keeps the old store as
`~/.local/state/omarchy/clipboard-plus-pins.json.migrated`.

Share that data folder in Syncthing only between Omarchy machines you trust with
your saved clipboard contents. Use the same folder ID on each machine and leave
permission syncing on (the default). File versioning is recommended so you can recover
earlier changes. Both machines need the same user name and home directory because
saved image paths are absolute. To ignore the short-lived staging file, you can
add `.saved-items.json.*` on its own line in the folder's `.stignore`.

The first sync between machines that already had saved items usually leaves a
conflict copy. The next time you open Clipboard Plus, it merges both sets of
items and removes the copy after checking the saved result. Both machines' items
are kept, so an item deleted while the machines were apart can come back.
If the copy is invalid or the merged store would exceed a limit, the footer
explains the problem and the copy stays in place.

An image can arrive after its pin or list entry. Its preview says *Not on this
machine yet*. Once the file arrives, try the action again or reopen the overlay.
Removing the last reference to an image moves the file into the private local
`~/.local/state/omarchy/clipboard-plus-released/` folder. Migration also moves
verified old image copies there. On opening, Clipboard Plus restores missing
images by content, even when their extensions differ. It then prunes released
copies older than 30 days whose content is absent from the current saved items.
It prunes nothing while a conflict copy remains, and it stops if the saved items
change while it runs.

## Actions menu

Press `Ctrl+.` or click **Actions** to open a searchable menu for the selected
entry. Type to match action names and aliases, case-insensitively, including fuzzy
abbreviations such as `cpy` for Copy or `brw url` for Open in browser. Multiple
terms must all match the same action. This search never changes the history query.

![Searchable Actions menu for a saved color in the Work list, with Pin, Save to list, Rename, and color commands](preview-actions.png)

The menu shows only applicable actions:

- **Pins and names:** *Pin* / *Unpin* comes first. History rows offer *Pin with
  name…*. Saved rows offer *Rename…* or *Rename pin…* (`F2`).
- **Lists:** *Save to list…* (`Ctrl+L`) changes an entry's memberships. Clipboard
  offers *New list…*. Inside a list, use *Rename list…*, *Remove from* the list
  (for example *Remove from Work*), or *Delete list…*. Every tab offers
  *All lists…* (`Ctrl+Shift+L`), including when no entry is selected.
- **Text:** trim lines or trailing whitespace, remove leading tabs, dedent, join
  lines, remove empty or duplicate lines, sort ascending or descending, and change
  case. Sorting is stable, case-insensitive, and lexicographic, not numeric.
- **Colors:** copy HEX, RGB(A), or HSL(A), edit the expression, or pick a screen
  color. The screen picker opens an editable draft without automatically copying.
- **Links:** open in the browser or copy the domain.
- **Images and single copied image files:** copy the image path, open its folder,
  save an image copy, or edit it in Omasnap.
- **Common:** Paste, Copy, *Expand preview* or *Close expanded preview*
  (`Ctrl+Space`), Edit text where supported, and a separate Remove action for
  history entries and pins. Oversized text supports Paste, Copy, and
  Remove. File-URI lists and image paths are not treated as prose for
  transformations.

The popup stays inside the existing clipboard card without enlarging it, shows
up to eight actions at once, and has a persistent scroll indicator only when
there are more actions to scroll through.

Use `Up` / `Down` or `Ctrl+J` / `Ctrl+K` to select an action, then `Enter` or a
pointer click to run it. No matches means Enter does nothing. `Escape`, `Ctrl+.`,
or a click outside the menu dismisses only Actions and preserves the previous
view and query. Existing entry shortcuts resume when the menu is closed.

Actions also opens from expanded previews and the text editor. Transformations
preview the full retained text in the editor, chain on the current draft, and
leave the original entry untouched. Only explicit Copy/Paste accepts the result
into history. Existing input/output limits and write-confirmation guards apply;
a blank transformed draft is editable but cannot be submitted. Dismissing Actions
preserves the draft, text selection, cursor, and scroll.
Source-entry menus close when history is replaced or a reload/write starts, so a
stale menu cannot act on a different entry.

Saving an image uses a local file dialog, retains its image extension, and never
replaces an existing file. Omasnap receives a private duplicate, not the original;
its Copy and Save work as usual (Save writes a new PNG to the screenshot folder),
and Clipboard Plus closes when the editor does so its preview stays usable.
Omasnap runs one editor at a time: starting another edit closes the first, whose
duplicate is then removed. Closing Clipboard Plus does not remove a duplicate
still in use. Each session cleans up only its own temporary files. Omasnap keeps
its own copy of edited images in its recent-captures shelf
(`~/.local/state/omasnap/recent/`), outside Clipboard Plus's cleanup.
Picker, file-dialog, and editor actions release the overlay's keyboard grab.

Image-copy saves require filesystem support for anonymous temporary files
(`O_TMPFILE`) and hard links for atomic no-overwrite publication. FAT/exFAT and
some FUSE/network destinations cannot provide these; the action fails rather
than falling back to a potentially replacing operation.
Disabling/reloading the plugin or restarting the shell while Omasnap is open can
kill its worker and leave the private copy behind. Close the editor first for
normal cleanup; ordinary closing of the clipboard window remains safe.

## Keyboard controls

| Key | Action |
| --- | --- |
| Type | Filter entries |
| `Up` / `Down`, `Ctrl+K` / `Ctrl+J` | Move selection |
| `Page Up` / `Page Down`, `Home` / `End` | Move through history |
| `Enter` | Paste the selected entry |
| `Shift+Enter` | Copy without pasting |
| `Alt+Enter` | Open the selected entry |
| `Ctrl+Space` | Open or close the expanded preview |
| `Ctrl+.` | Open or close the searchable actions menu |
| `Ctrl+E` | Edit the selected text entry |
| `Ctrl+P` | Pin or unpin the selected entry |
| `Ctrl+L` | Open or close the Save to list picker |
| `Ctrl+Shift+L` | Open or close All lists |
| `Alt+Up` / `Alt+Down`, `Alt+K` / `Alt+J` | In All lists, move the highlighted list earlier / later |
| `F2` / `Delete` | In All lists, rename / delete the highlighted list |
| `Tab` / `Shift+Tab` | Switch to the next / previous tab when lists exist |
| `F2` | Rename the selected saved item |
| `Ctrl+1` / `2` / `3` / `4` / `5` | Show all / text / links / images / colors |
| `Ctrl+T` / `Ctrl+Shift+T` | Cycle filters forward / backward |
| `Ctrl+R` | Reload history, pins, and lists from disk |
| `Delete` | Remove a history entry, confirm deleting a pin, or confirm removal from the current list. On a Clipboard `LISTS` result, show its memberships and the `Ctrl+L` shortcut |
| `Shift+Delete` | On Clipboard, confirm clearing history. Pins and lists are kept |
| `Escape` | Clear the search, close a detail view, or close the overlay |

In the text editor:

- `Ctrl+Enter` pastes the edited text.
- `Ctrl+Shift+Enter` or `Ctrl+S` copies the edited text.
- `Escape` cancels editing.

## Privacy and permissions

Clipboard Plus runs unsandboxed inside the existing Omarchy shell, as all
Omarchy shell plugins do. It can therefore read clipboard contents, which may
contain sensitive information.

The plugin:

- reads and updates `~/.local/state/omarchy/clipboard-history.json`;
- stores pins and lists in its own `~/.local/share/io.github.idr4n.clipboard-plus/saved-items.json` and
  saved-image copies in its adjacent `images/` folder, written
  atomically with the same entry validation and size limits as history;
- keeps released image copies in `~/.local/state/omarchy/clipboard-plus-released/`
  for at least 30 days;
- refuses raw history files over 4 MiB before JSON parsing and retains the
  first 300 disk positions;
- represents individual text entries over 1,048,576 code units as
  metadata-only rows that preserve their disk indices for paste, copy, and
  open while keeping their contents out of search, preview, and editing;
- keeps history writes disabled while any oversized placeholder would remain;
  the last one can be deleted directly, while multiple require clearing
  history or removing them with the stock clipboard manager;
- caps aggregate retained text at 4,194,304 code units and rejects
  modifications that would exceed the cap instead of silently dropping entries;
- validates persisted image-entry paths and MIME types before loading previews;
- invokes Omarchy's packaged `omarchy-clipboard-paste-text`,
  `omarchy-clipboard-paste-file`, and `omarchy-clipboard-open` helpers;
- stores edited text as a new stock-format history entry and invokes it by
  history index, and sends saved text to `wl-copy` on standard input, so
  clipboard contents are not exposed through process arguments;
- makes network requests only to fetch link favicons, under the rules in
  [Link favicons](#link-favicons), and caches them in
  `~/.cache/clipboard-plus/favicons/`;
- requests no elevated privileges; and
- starts no persistent watcher, service, installer, or second Quickshell
  instance.

Removing or clearing entries modifies the history shared with the stock
clipboard manager.

## Remove

First remove the Clipboard Plus binding block from
`~/.config/hypr/bindings.lua` and reload Hyprland. Omarchy's stock
`SUPER+CTRL+V` binding will then be restored from its default configuration.

Remove the plugin:

```sh
omarchy plugin remove io.github.idr4n.clipboard-plus
```

## Development

Run the manifest validator, QML linter, model tests, and helper tests from the
repository root. `tests/clipboard-files.sh` also runs the Python copy,
pinned-image, saved-items store and image-recovery, and favicon regressions;
the favicon tests need `openssl` for a throwaway test CA and use only a
loopback TLS server, never the internet:

```sh
omarchy plugin validate .
qmllint -I "$OMARCHY_PATH/shell" Clipboard.qml
node tests/clipboard-history.js
bash tests/clipboard-files.sh
```

Before releasing, also exercise open, close, paste, copy, edit, disable,
re-enable, shell restart, and removal against a current Omarchy Quattro
installation.

## Acknowledgements

Clipboard Plus is derived from Omarchy's stock clipboard history model and
overlay, then extended with filtering, expanded previews, text editing, and
contextual actions.
The stock Omarchy clipboard
[implementation](https://github.com/basecamp/omarchy/tree/quattro/shell/plugins/clipboard)
is MIT-licensed; `LICENSE` retains its upstream copyright notice.

### Third-party notices

The interface icons in `Icons.js` are from
[Hugeicons](https://hugeicons.com) free stroke-rounded icons
(`@hugeicons/core-free-icons`), MIT License, Copyright (c) 2025 Hugeicons.

## License

[MIT](LICENSE). Bundled Hugeicons path data in `Icons.js` remains under its own
MIT license; see [Third-party notices](#third-party-notices).
