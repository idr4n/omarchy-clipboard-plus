# Clipboard Plus

A keyboard-first clipboard history overlay for Omarchy Quattro. Search and filter
entries, preview text and images, and use contextual actions to transform text,
work with colors, or edit an image without changing the original.

![Clipboard Plus cover: the headline "Find it. Refine it. Paste it." beside the clipboard overlay with an image entry selected and its Actions menu open](preview.png)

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
- Paste, copy, open, remove, or clear history entries from the keyboard
- Follow the active Omarchy theme through the shell's shared UI components

## Overview

![Clipboard Plus with type filters, two-line history rows, and a color preview](preview-overview.png)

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

Classification makes no network requests. Copy, paste, edit, and `Alt+Enter`
retain the original clipboard value and existing history-index actions.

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
Omasnap annotator. Image saving uses the system Python 3 standard library.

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

## Actions menu

Press `Ctrl+.` or click **Actions** to open a searchable menu for the selected
entry. Type to match action names and aliases, case-insensitively, including fuzzy
abbreviations such as `cpy` for Copy or `brw url` for Open in browser. Multiple
terms must all match the same action. This search never changes the history query.

![Searchable Actions menu with color commands and an overflow scroll indicator](preview-actions.png)

The menu shows only applicable actions:

- **Text:** trim lines or trailing whitespace, remove leading tabs, dedent, join
  lines, remove empty or duplicate lines, sort ascending or descending, and change
  case. Sorting is stable, case-insensitive, and lexicographic, not numeric.
- **Colors:** copy HEX, RGB(A), or HSL(A), edit the expression, or pick a screen
  color. The screen picker opens an editable draft without automatically copying.
- **Links:** open in the browser or copy the domain.
- **Images and single copied image files:** copy the image path, open its folder,
  save an image copy, or edit it in Omasnap.
- **Common:** Paste, Copy, Edit text where supported, and a separated Remove
  entry action. Oversized text retains only Paste, Copy, and Remove. File-URI lists
  and image paths are not treated as prose for transformations.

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
| `Alt+Enter` | Open with Omarchy's clipboard opener |
| `Ctrl+Space` | Open or close the expanded preview |
| `Ctrl+.` | Open or close the searchable actions menu |
| `Ctrl+E` | Edit the selected text entry |
| `Ctrl+1` / `2` / `3` / `4` / `5` | Show all / text / links / images / colors |
| `Ctrl+T` / `Ctrl+Shift+T` | Cycle filters forward / backward |
| `Ctrl+R` | Reload history from disk |
| `Delete` | Remove the selected history entry |
| `Shift+Delete` | Confirm clearing all history |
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
  history index, so edited clipboard contents are not exposed through process
  arguments;
- makes no network requests;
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

Run the manifest validator, QML linter, model tests, and image-worker tests from
the repository root:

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
