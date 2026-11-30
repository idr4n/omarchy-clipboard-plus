var maxHistoryFileBytes = 4 * 1024 * 1024
var maxHistoryEntries = 300
var maxEntryTextLength = 1024 * 1024
var maxAggregateTextLength = 4 * 1024 * 1024
var maxImagePathLength = 4096
var maxCapturedAtLength = 64
var allowedImageMimes = {
  "image/png": true,
  "image/jpeg": true,
  "image/webp": true,
  "image/gif": true,
  "image/bmp": true,
  "image/tiff": true
}

function utf8ByteLength(value) {
  var text = String(value === undefined || value === null ? "" : value)
  var bytes = 0

  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      var next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }

  return bytes
}

var colorNumberPattern = "[+-]?(?:\\d*\\.\\d+|\\d+)(?:e[+-]?\\d+)?"
var colorComponentPattern = new RegExp("^(" + colorNumberPattern + ")(%?)$", "i")
var colorHuePattern = new RegExp("^(" + colorNumberPattern + ")(deg|rad|grad|turn)?$", "i")

function colorComponent(token, scale, percentOnly) {
  var match = token.match(colorComponentPattern)
  if (!match || (percentOnly && !match[2])) return NaN
  var value = Number(match[1])
  var maximum = match[2] ? 100 : scale
  if (!isFinite(value) || value < 0 || value > maximum) return NaN
  return value / maximum
}

function parseColor(text) {
  var value = String(text || "").trim()
  var hex = value.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)
    || value.match(/^([0-9a-f]{6}(?:[0-9a-f]{2})?)$/i)
  if (hex) {
    var digits = hex[1]
    if (digits.length <= 4) {
      var expanded = ""
      for (var i = 0; i < digits.length; i++) expanded += digits.charAt(i) + digits.charAt(i)
      digits = expanded
    }
    return {
      red: parseInt(digits.slice(0, 2), 16) / 255,
      green: parseInt(digits.slice(2, 4), 16) / 255,
      blue: parseInt(digits.slice(4, 6), 16) / 255,
      alpha: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
    }
  }

  var call = value.match(/^(rgba?|hsla?)\(([^()]*)\)$/i)
  if (!call) return null
  var rgb = call[1].toLowerCase().indexOf("rgb") === 0
  var body = call[2].trim()
  var legacy = body.indexOf(",") >= 0
  var channels
  var alphaToken
  if (legacy) {
    if (body.indexOf("/") >= 0) return null
    channels = body.split(",")
    if (channels.length !== 3 && channels.length !== 4) return null
    for (var j = 0; j < channels.length; j++) channels[j] = channels[j].trim()
    if (channels.length === 4) alphaToken = channels.pop()
    if (rgb) {
      var percentages = channels[0].indexOf("%") >= 0
      if ((channels[1].indexOf("%") >= 0) !== percentages
          || (channels[2].indexOf("%") >= 0) !== percentages) return null
    }
  } else {
    var slash = body.split("/")
    if (slash.length > 2) return null
    channels = slash[0].trim().split(/\s+/)
    if (channels.length !== 3) return null
    if (slash.length === 2) alphaToken = slash[1].trim()
  }

  var alpha = alphaToken === undefined ? 1 : colorComponent(alphaToken, 1, false)
  if (isNaN(alpha)) return null
  if (rgb) {
    var red = colorComponent(channels[0], 255, false)
    var green = colorComponent(channels[1], 255, false)
    var blue = colorComponent(channels[2], 255, false)
    if (isNaN(red) || isNaN(green) || isNaN(blue)) return null
    return { red: red, green: green, blue: blue, alpha: alpha }
  }

  var hueMatch = channels[0].match(colorHuePattern)
  var saturation = colorComponent(channels[1], 100, true)
  var lightness = colorComponent(channels[2], 100, true)
  if (!hueMatch || isNaN(saturation) || isNaN(lightness)) return null
  var hue = Number(hueMatch[1])
  if (!isFinite(hue)) return null
  var unit = String(hueMatch[2] || "deg").toLowerCase()
  var period = unit === "turn" ? 1 : unit === "rad" ? Math.PI * 2 : unit === "grad" ? 400 : 360
  // Reduce before scaling so a finite, very large hue cannot overflow.
  hue = ((hue % period) + period) % period / period * 6
  var chroma = 2 * Math.min(lightness, 1 - lightness) * saturation
  var secondary = chroma * (1 - Math.abs(hue % 2 - 1))
  var offset = lightness - chroma / 2
  var sector = Math.floor(hue)
  return {
    red: offset + (sector === 0 || sector === 5 ? chroma : sector === 1 || sector === 4 ? secondary : 0),
    green: offset + (sector === 1 || sector === 2 ? chroma : sector === 0 || sector === 3 ? secondary : 0),
    blue: offset + (sector === 3 || sector === 4 ? chroma : sector === 2 || sector === 5 ? secondary : 0),
    alpha: alpha
  }
}

function colorHex(color) {
  var result = "#"
  var channels = [color.red, color.green, color.blue]
  if (color.alpha < 1) channels.push(color.alpha)
  for (var i = 0; i < channels.length; i++) {
    var byte = Math.round(channels[i] * 255).toString(16).toUpperCase()
    result += byte.length < 2 ? "0" + byte : byte
  }
  return result
}

function detectColor(text) {
  var color = parseColor(text)
  return color ? colorHex(color) : ""
}

function colorNumber(value) {
  return String(Number(value.toPrecision(6)))
}

function colorDetails(text) {
  var color = parseColor(text)
  if (!color) return null
  var maximum = Math.max(color.red, color.green, color.blue)
  var minimum = Math.min(color.red, color.green, color.blue)
  var delta = maximum - minimum
  var lightness = (maximum + minimum) / 2
  var saturation = delta === 0 ? 0 : delta / (lightness <= 0.5
    ? maximum + minimum : (1 - maximum) + (1 - minimum))
  var hue = 0
  if (delta !== 0) {
    if (maximum === color.red) hue = (color.green - color.blue) / delta
    else if (maximum === color.green) hue = (color.blue - color.red) / delta + 2
    else hue = (color.red - color.green) / delta + 4
    hue = ((hue * 60) + 360) % 360
  }
  var translucent = color.alpha < 1
  var alpha = translucent ? ", " + colorNumber(color.alpha) : ""
  color.hex = colorHex(color)
  color.rgb = (translucent ? "rgba(" : "rgb(")
    + colorNumber(color.red * 255) + ", " + colorNumber(color.green * 255) + ", "
    + colorNumber(color.blue * 255) + alpha + ")"
  color.hsl = (translucent ? "hsla(" : "hsl(")
    + colorNumber(hue) + ", " + colorNumber(saturation * 100) + "%, "
    + colorNumber(lightness * 100) + "%" + alpha + ")"
  return color
}

function oversizedTextResult(length, preserveOversized) {
  if (!preserveOversized)
    return { status: "oversized", entry: null, textLength: 0, containsOversized: true }

  return {
    status: "ok",
    entry: {
      type: "text",
      text: "",
      oversized: true,
      originalLength: length
    },
    textLength: 0,
    containsOversized: true
  }
}

function checkedEntry(value, preserveOversized, acceptPlaceholder) {
  var text
  if (typeof value === "string") {
    text = value
    if (text.length > maxEntryTextLength) return oversizedTextResult(text.length, preserveOversized)
    if (text.trim().length === 0)
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
    return {
      status: "ok",
      entry: { type: "text", text: text, color: detectColor(text) },
      textLength: text.length,
      containsOversized: false
    }
  }

  if (!value || typeof value !== "object")
    return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
  var type = typeof value.type === "string" ? value.type : (typeof value.kind === "string" ? value.kind : "")

  if (type === "text") {
    if (value.oversized === true) {
      if (!acceptPlaceholder)
        return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
      var originalLength = Number(value.originalLength)
      if (!isFinite(originalLength)
          || Math.floor(originalLength) !== originalLength
          || originalLength <= maxEntryTextLength
          || originalLength > maxHistoryFileBytes)
        return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
      return oversizedTextResult(originalLength, preserveOversized)
    }

    if (typeof value.text !== "string")
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
    text = value.text
    if (text.length > maxEntryTextLength) return oversizedTextResult(text.length, preserveOversized)
    if (text.trim().length === 0)
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
    return {
      status: "ok",
      entry: { type: "text", text: text, color: detectColor(text) },
      textLength: text.length,
      containsOversized: false
    }
  }

  if (type === "image") {
    if (typeof value.path !== "string")
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
    var path = value.path
    if (!path || path.length > maxImagePathLength || path.charAt(0) !== "/" || /[\u0000\r\n]/.test(path))
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }

    var mime = value.mime === undefined || value.mime === null || value.mime === "" ? "image/png" : value.mime
    if (typeof mime !== "string" || !allowedImageMimes[mime])
      return { status: "invalid", entry: null, textLength: 0, containsOversized: false }

    var entry = { type: "image", path: path, mime: mime }
    if (value.capturedAt !== undefined && value.capturedAt !== null) {
      if (typeof value.capturedAt !== "string"
          || value.capturedAt.length > maxCapturedAtLength
          || /[\u0000\r\n]/.test(value.capturedAt))
        return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
      entry.capturedAt = value.capturedAt
    }
    return { status: "ok", entry: entry, textLength: 0, containsOversized: false }
  }

  return { status: "invalid", entry: null, textLength: 0, containsOversized: false }
}

function normalizeEntry(value) {
  var result = checkedEntry(value, true, true)
  return result.status === "ok" ? result.entry : null
}

function entryKey(entry) {
  if (!entry) return ""
  if (entry.type === "image") return "image:" + String(entry.path || "")
  return "text:" + String(entry.text || "")
}

function historyResult(status, entries, truncated, containsOversized) {
  return {
    status: status,
    entries: entries || [],
    truncated: !!truncated,
    containsOversized: !!containsOversized
  }
}

function normalizedEntryLimit(limit) {
  var max = limit === undefined || limit === null ? maxHistoryEntries : Number(limit)
  if (isNaN(max)) max = maxHistoryEntries
  return Math.min(maxHistoryEntries, Math.max(0, Math.floor(max)))
}

function validateHistory(history, limit, acceptPlaceholders) {
  if (!Array.isArray(history)) return historyResult("invalid", [])

  var max = normalizedEntryLimit(limit)
  var count = Math.min(history.length, max)
  var aggregateTextLength = 0
  var containsOversized = false
  var entries = []
  var canAcceptPlaceholders = acceptPlaceholders !== false

  for (var i = 0; i < count; i++) {
    var result = checkedEntry(history[i], true, canAcceptPlaceholders)
    if (result.status !== "ok") return historyResult(result.status, [])
    if (result.textLength > maxAggregateTextLength - aggregateTextLength)
      return historyResult("oversized", [])
    aggregateTextLength += result.textLength
    containsOversized = containsOversized || result.containsOversized
    entries.push(result.entry)
  }

  return historyResult("ok", entries, history.length > max, containsOversized)
}

function parseHistory(raw) {
  var source = String(raw || "[]")
  if (utf8ByteLength(source) > maxHistoryFileBytes) return historyResult("oversized", [])

  try {
    var parsed = JSON.parse(source)
    return validateHistory(parsed, maxHistoryEntries, false)
  } catch (e) {
    return historyResult("invalid", [])
  }
}

// If the entry at trackedIndex survives deduplication and the cap, report its
// new index. Validation creates fresh objects, even for identical records.
function addEntry(history, entry, limit, trackedIndex) {
  var current = validateHistory(history, limit)
  if (current.status !== "ok") return current
  if (current.containsOversized)
    return historyResult("oversized", current.entries, current.truncated, true)

  var added = checkedEntry(entry, false, false)
  if (added.status !== "ok")
    return historyResult(added.status, current.entries, current.truncated)

  var max = normalizedEntryLimit(limit)
  if (max === 0) return historyResult("ok", [])

  var key = entryKey(added.entry)
  var next = [added.entry]
  var aggregateTextLength = added.textLength
  var retainedIndex = -1

  for (var i = 0; i < current.entries.length && next.length < max; i++) {
    var existing = checkedEntry(current.entries[i], false, true)
    if (existing.status !== "ok")
      return historyResult(existing.status, current.entries, current.truncated)
    if (entryKey(existing.entry) === key) continue
    if (existing.textLength > maxAggregateTextLength - aggregateTextLength)
      return historyResult("oversized", current.entries, current.truncated)
    aggregateTextLength += existing.textLength
    if (i === trackedIndex) retainedIndex = next.length
    next.push(existing.entry)
  }

  var result = historyResult("ok", next, current.truncated || i < current.entries.length)
  if (retainedIndex >= 0) result.retainedIndex = retainedIndex
  return result
}

function serializeHistory(history, limit, trailingNewlines) {
  var validated = validateHistory(history, limit)
  if (validated.status !== "ok" || validated.containsOversized) {
    return {
      status: validated.status === "ok" ? "oversized" : validated.status,
      text: "",
      truncated: validated.truncated,
      containsOversized: validated.containsOversized
    }
  }

  var stored = []
  for (var i = 0; i < validated.entries.length; i++) {
    var entry = validated.entries[i]
    if (entry.type === "text") {
      stored.push({ type: "text", text: entry.text })
      continue
    }

    var image = { type: "image", path: entry.path, mime: entry.mime }
    if (entry.capturedAt !== undefined) image.capturedAt = entry.capturedAt
    stored.push(image)
  }

  var suffix = Number(trailingNewlines) === 2 ? "\n\n" : "\n"
  var text = JSON.stringify(stored, null, 2) + suffix
  if (utf8ByteLength(text) > maxHistoryFileBytes)
    return { status: "oversized", text: "", truncated: validated.truncated, containsOversized: false }

  return { status: "ok", text: text, truncated: validated.truncated, containsOversized: false }
}

function historiesEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false

  for (var i = 0; i < left.length; i++) {
    var leftResult = checkedEntry(left[i], true, true)
    var rightResult = checkedEntry(right[i], true, true)
    if (leftResult.status !== "ok" || rightResult.status !== "ok") return false

    var leftEntry = leftResult.entry
    var rightEntry = rightResult.entry
    if (leftEntry.type !== rightEntry.type) return false
    if (leftEntry.type === "text") {
      if (!!leftEntry.oversized !== !!rightEntry.oversized) return false
      if (leftEntry.oversized) {
        if (leftEntry.originalLength !== rightEntry.originalLength) return false
      } else if (leftEntry.text !== rightEntry.text) {
        return false
      }
    } else if (leftEntry.path !== rightEntry.path
        || leftEntry.mime !== rightEntry.mime
        || String(leftEntry.capturedAt || "") !== String(rightEntry.capturedAt || "")) {
      return false
    }
  }

  return true
}

function historyWriteDisposition(result, expected, reportedSaved, failed) {
  if (!reportedSaved && !failed) return "pending"
  if (reportedSaved
      && !failed
      && result
      && result.status === "ok"
      && historiesEqual(result.entries, expected))
    return "confirmed"
  return "failed"
}

function removeEntryAt(history, index) {
  var values = Array.isArray(history) ? history : []
  var target = Number(index)
  if (isNaN(target) || target < 0 || target >= values.length) return values.slice()

  var next = values.slice()
  next.splice(target, 1)
  return next
}

function clearHistory() {
  return []
}

function searchableText(entry) {
  if (!entry || entry.oversized) return ""
  if (entry.type === "image") return "image screenshot " + String(entry.mime || "") + " " + String(entry.capturedAt || "")
  return String(entry.text || "") + " " + fileEntryText(entry) + " " + String(entry.color || "")
}

function decodeFileUri(uri) {
  var value = String(uri || "").trim()
  if (value.indexOf("file://") !== 0) return ""

  var path = value.substring(7)
  if (path.indexOf("localhost/") === 0) path = path.substring(9)
  if (path.charAt(0) !== "/") return ""

  try { return decodeURIComponent(path) } catch (e) { return path }
}

function filePaths(entry) {
  if (!entry || entry.type !== "text") return []

  var lines = String(entry.text || "").split(/\r?\n/)
  var paths = []
  for (var i = 0; i < lines.length; i++) {
    var path = decodeFileUri(lines[i])
    if (path) paths.push(path)
  }
  return paths
}

function fileName(path) {
  var parts = String(path || "").split("/")
  return parts.length > 0 ? parts[parts.length - 1] : String(path || "")
}

function isImagePath(path) {
  return /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(String(path || ""))
}

function fileEntryText(entry) {
  var paths = filePaths(entry)
  if (paths.length === 0) return ""
  if (paths.length === 1) return fileName(paths[0])
  return paths.length + " files"
}

function imagePreviewText(entry) {
  var timestamp = String(entry && entry.capturedAt || "")
  if (!timestamp) return "Image"

  var label = String(entry && entry.mime || "") === "image/png" ? "Screenshot" : "Image"
  return label + " from " + timestamp
}
function oversizedTextLabel(entry) {
  return "Oversized text (" + String(entry.originalLength || 0) + " characters) — paste or copy only"
}


function previewText(entry) {
  if (!entry) return ""
  if (entry.oversized) return oversizedTextLabel(entry)
  if (entry.type === "image") return imagePreviewText(entry)
  var fileText = fileEntryText(entry)
  if (fileText) return fileText
  return String(entry.text || "").replace(/\s+/g, " ")
}

function fullText(entry) {
  if (!entry) return ""
  if (entry.oversized) return oversizedTextLabel(entry)
  var paths = filePaths(entry)
  if (paths.length > 0) return paths.join("\n")
  return String(entry.text || "")
}

// Search and ordinary previews only need a bounded prefix. Expanded previews
// and the editor retrieve the selected entry lazily by history index.
var displayTextLimit = 8192

function cappedEntry(entry) {
  if (!entry || entry.type !== "text" || entry.text.length <= displayTextLimit) return entry

  var cut = entry.text.lastIndexOf("\n", displayTextLimit)
  return {
    type: "text",
    text: entry.text.slice(0, cut > 0 ? cut : displayTextLimit),
    color: entry.color || ""
  }
}

function linkDomain(text) {
  var source = String(text || "")
  if (source.length > displayTextLimit) return ""
  var value = source.trim()
  if (!value || /[\s\u0000-\u001f\u007f"'<>\\]/.test(value)) return ""

  // Match complete values, not the URL fragments the packaged opener can find
  // inside prose. Keep bare-domain recognition compatible with that helper.
  var url = value.match(/^https?:\/\/([^/?#]+)(?:[/?#].*)?$/)
  if (!url) {
    var bare = value.match(/^([a-z0-9][a-z0-9.-]+\.[a-z]{2,})(?:\/.*)?$/i)
    return bare ? bare[1].toLowerCase() : ""
  }

  var authority = url[1]
  var host = authority.slice(authority.lastIndexOf("@") + 1)
  var domain = host.charAt(0) === "["
    ? host.match(/^(\[[0-9a-f:.]+\])(?::[0-9]+)?$/i)
    : host.match(/^([^:\[\]]+)(?::[0-9]+)?$/)
  return domain ? domain[1].toLowerCase() : ""
}

// A whole-entry inline link on one line. The label's brackets balance (a backslash
// escapes the next character) and the label holds no link of its own; the URL's
// parentheses balance and its closing parenthesis ends the entry.
function markdownLink(text) {
  if (typeof text !== "string") return null
  var value = text.trim()
  if (value.charAt(0) !== "[" || /[\n\v\f\r\u0085\u2028\u2029]/.test(value)) return null
  var depth = 1
  var i
  for (i = 1; i < value.length; i++) {
    var c = value.charAt(i)
    if (c === "\\") i++
    else if (c === "[") depth++
    else if (c === "]") {
      if (--depth === 0) break
      if (value.charAt(i + 1) === "(") return null
    }
  }
  if (depth !== 0 || value.charAt(i + 1) !== "(") return null
  var label = value.slice(1, i).replace(/\\([!-\/:-@\[-`{-~])/g, "$1").trim()
  if (!label) return null

  var start = i + 2
  depth = 1
  for (i = start; i < value.length; i++) {
    if (value[i] === "(") depth++
    else if (value[i] === ")" && --depth === 0) break
  }
  if (i !== value.length - 1) return null
  var url = value.slice(start, i)
  if (url !== url.trim() || !linkDomain(url)) return null
  var target = /^https?:\/\//.test(url) ? url : "https://" + url
  return linkDomain(target) ? { label: label, url: url, target: target } : null
}

// Link favicons (docs/clipboard-layout-pins/spec.md, slice 3). ClipboardFavicon.py
// applies the same host rules again; these keep ineligible rows from ever queuing a
// request. Special-use suffixes are single labels; `.home.arpa` is covered by `arpa`.
var faviconSpecialSuffixes = {
  localhost: true, local: true, localdomain: true, internal: true, intranet: true, lan: true,
  home: true, corp: true, "private": true, arpa: true, onion: true, test: true, example: true, invalid: true
}

// An eligible lowercase ASCII DNS name, or "". IP literals never qualify: the last
// label must be alphabetic or Punycode.
function faviconHostName(value) {
  var host = String(value === undefined || value === null ? "" : value)
  // ASCII is checked before lowercasing: case mapping turns some non-ASCII
  // characters (the Kelvin sign, for one) into ASCII letters.
  if (!host || host.length > 254 || !/^[A-Za-z0-9.-]+$/.test(host)) return ""
  if (host.charAt(host.length - 1) === ".") host = host.slice(0, -1)
  host = host.toLowerCase()
  if (!host || host.length > 253) return ""
  var labels = host.split(".")
  if (labels.length < 2) return ""
  for (var i = 0; i < labels.length; i++) {
    if (!/^[a-z0-9-]{1,63}$/.test(labels[i]) || labels[i].charAt(0) === "-" || labels[i].charAt(labels[i].length - 1) === "-")
      return ""
  }
  var top = labels[labels.length - 1]
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(top)) return ""
  if (Object.prototype.hasOwnProperty.call(faviconSpecialSuffixes, top)) return ""
  return host
}

// The host whose favicon a link row may show: only explicit http(s) URLs on the
// default port or an explicit :443/:80, never bare domains or user information.
function faviconHost(text) {
  var source = String(text || "")
  if (source.length > displayTextLimit) return ""
  var value = source.trim()
  if (!value || /[\s\u0000-\u001f\u007f"'<>\\]/.test(value)) return ""
  var url = value.match(/^https?:\/\/([^/?#]+)(?:[/?#].*)?$/)
  if (!url || url[1].indexOf("@") >= 0) return ""
  var authority = url[1].match(/^([^:]+)(?::(443|80))?$/)
  return authority ? faviconHostName(authority[1]) : ""
}

// The favicon cache directory ClipboardFavicon.py uses: absolute XDG_CACHE_HOME,
// else HOME/.cache. Anything not canonical yields "" and disables favicons.
function faviconDirectory(cacheHome, home) {
  var base = String(cacheHome || "")
  if (base.charAt(0) !== "/") {
    var user = String(home || "")
    if (user.charAt(0) !== "/") return ""
    base = user.replace(/\/+$/, "") + "/.cache"
  }
  base = base.replace(/\/+$/, "")
  if (!base || /[\u0000-\u001f\u007f]/.test(base) || base.indexOf("//") >= 0
      || (base + "/").indexOf("/./") >= 0 || (base + "/").indexOf("/../") >= 0) return ""
  return base + "/clipboard-plus/favicons"
}

function validFaviconFile(name) {
  return typeof name === "string" && /^[0-9a-f]{64}-[0-9a-f]{16}\.png$/.test(name)
}

// The helper's one JSON line: ok with a valid basename and tone, none, or retry.
// A missing tone (an older helper) is ""; anything else, including an unknown tone
// or a failed exit, counts as retry.
function faviconResult(exitCode, output) {
  var retry = { status: "retry", file: "", tone: "" }
  var text = String(output || "")
  if (exitCode !== 0 || text.length > 512 || !/^[^\n]+\n$/.test(text)) return retry
  var value
  try { value = JSON.parse(text) } catch (e) { return retry }
  if (!value || typeof value !== "object" || Array.isArray(value)) return retry
  if (value.status === "ok") {
    var tone = value.tone === undefined ? "" : value.tone
    if (!validFaviconFile(value.file) || (tone !== "" && tone !== "dark" && tone !== "light")) return retry
    return { status: "ok", file: value.file, tone: tone }
  }
  if (value.status === "none") return { status: "none", file: "", tone: "" }
  return retry
}

// Favicon plates. A "dark" or "light" favicon (see ClipboardFavicon.py) sits on a
// contrasting disc only when the surface under it would hide it. Colors are plain
// { r, g, b, a } objects in 0..1; QML colors qualify as they are.
var faviconSurfaceTints = { row: 0.08, selected: 0.08, preview: 0.035 }
var faviconToneLuminance = { dark: 0.02, light: 0.80 }

function plainColor(color, alpha) {
  var value = color || {}
  return {
    r: Number(value.r) || 0, g: Number(value.g) || 0, b: Number(value.b) || 0,
    a: alpha === undefined ? (value.a === undefined ? 1 : Number(value.a) || 0) : alpha
  }
}

function srgbLinear(channel) {
  var c = Math.min(1, Math.max(0, channel))
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

// WCAG relative luminance of a color's RGB, ignoring alpha.
function relativeLuminance(color) {
  var c = plainColor(color)
  return 0.2126 * srgbLinear(c.r) + 0.7152 * srgbLinear(c.g) + 0.0722 * srgbLinear(c.b)
}

// TOP composited source-over onto BASE.
function over(base, top) {
  var lower = plainColor(base)
  var upper = plainColor(top)
  var a = upper.a + lower.a * (1 - upper.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  function channel(name) { return (upper[name] * upper.a + lower[name] * lower.a * (1 - upper.a)) / a }
  return { r: channel("r"), g: channel("g"), b: channel("b"), a: a }
}

function contrastRatio(first, second) {
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

// The opaque color the card is drawn on: the menu background without its alpha,
// else the theme background, else black or white opposite the text.
function faviconBaseBackground(colors) {
  var background = plainColor(colors.background)
  if (background.a > 0) return plainColor(background, 1)
  var fallback = plainColor(colors.fallbackBackground)
  if (fallback.a > 0) return plainColor(fallback, 1)
  return relativeLuminance(colors.foreground) >= 0.18 ? { r: 0, g: 0, b: 0, a: 1 } : { r: 1, g: 1, b: 1, a: 1 }
}

// The surface a favicon sits on: "row" (the avatar's tint over the card),
// "selected" (the tint over the selection), or "preview" (the preview pane).
function faviconSurface(colors, surface) {
  var base = faviconBaseBackground(colors)
  if (surface === "selected")
    return over(over(base, colors.selectedBackground), plainColor(colors.selectedText, faviconSurfaceTints.selected))
  return over(base, plainColor(colors.foreground, surface === "preview" ? faviconSurfaceTints.preview : faviconSurfaceTints.row))
}

// The plate color { r, g, b, a } for a favicon of TONE on SURFACE, or null when
// it needs none. COLORS: { background, fallbackBackground, foreground,
// selectedBackground, selectedText }. The plate is never the accent: it is the
// text or background color when that contrasts, else a neutral.
function faviconPlate(tone, colors, surface) {
  if ((tone !== "dark" && tone !== "light") || !colors) return null
  var surfaceLuminance = relativeLuminance(faviconSurface(colors, surface))
  if (contrastRatio(surfaceLuminance, faviconToneLuminance[tone]) >= 3) return null
  var foreground = plainColor(colors.foreground, 0.9)
  var base = plainColor(faviconBaseBackground(colors), 0.9)
  if (tone === "dark") {
    if (relativeLuminance(foreground) >= 0.40) return foreground
    if (relativeLuminance(base) >= 0.40) return base
    return { r: 0xf0 / 255, g: 0xf0 / 255, b: 0xf0 / 255, a: 0.9 }
  }
  if (relativeLuminance(foreground) <= 0.15) return foreground
  if (relativeLuminance(base) <= 0.15) return base
  return { r: 0x1c / 255, g: 0x1c / 255, b: 0x1e / 255, a: 0.9 }
}

function normalizedTypeFilter(value) {
  var filter = String(value || "all").toLowerCase()
  return filter === "text" || filter === "links" || filter === "images" || filter === "colors" ? filter : "all"
}

// One display row for a normalized entry. Metadata comes from the complete entry;
// search and preview text use a bounded prefix.
function prepareEntryRow(normalized, index) {
  var entry = cappedEntry(normalized)

  var paths = filePaths(entry)
  var isFile = paths.length > 0
  var allPaths = isFile && entry !== normalized ? filePaths(normalized) : paths
  var isImage = entry.type === "image"
  var isOversized = entry.type === "text" && entry.oversized === true
  var isImageFile = isFile && allPaths.length === 1 && isImagePath(paths[0])
  var color = entry.type === "text" && !isOversized ? String(entry.color || "") : ""
  var linkText = !isImage && !isOversized && !isFile && !color ? normalized.text : ""
  var markdown = markdownLink(linkText)
  if (markdown) linkText = markdown.url
  var domain = linkDomain(linkText)

  var previewPath = isImage ? String(entry.path || "") : (isImageFile ? paths[0] : "")
  var wordCount = null
  var lineCount = null
  if (!isImage && !isOversized && !isFile) {
    wordCount = 0
    lineCount = 1
    var words = /\S+/g
    var breaks = /\r\n|[\r\n\u2028\u2029]/g
    while (words.test(normalized.text)) wordCount++
    while (breaks.test(normalized.text)) lineCount++
  }
  var directory = ""
  for (var j = 0; j < allPaths.length; j++) {
    var parent = allPaths[j].slice(0, allPaths[j].lastIndexOf("/")) || "/"
    if (j === 0) directory = parent
    else if (parent !== directory) {
      directory = ""
      break
    }
  }
  return {
    entryType: isOversized ? "oversized" : (color ? "color" : (isFile ? "file" : (domain ? "link" : entry.type))),
    fullText: isImage ? "" : fullText(entry),
    previewText: isFile ? (allPaths.length === 1 ? fileName(paths[0]) : allPaths.length + " files") : previewText(entry),
    previewImage: previewPath,
    color: color,
    colorDetails: color ? colorDetails(normalized.text) : null,
    path: isImage ? String(entry.path || "") : (isFile && allPaths.length === 1 ? paths[0] : ""),
    mime: isImage ? String(entry.mime || "image/png") : "text/plain",
    searchText: searchableText(entry).toLowerCase(),
    wordCount: wordCount,
    lineCount: lineCount,
    fileCount: allPaths.length,
    directory: directory.slice(0, displayTextLimit),
    linkDomain: domain,
    linkUrl: markdown ? markdown.target : "",
    faviconHost: domain ? faviconHost(linkText) : "",
    matchKeys: entryMatchKeys(normalized),
    stored: false,
    itemId: "",
    pinned: false,
    name: "",
    index: index
  }
}

// Prepare one bounded snapshot per history change. Searching it must not recount
// complete payloads or derive metadata from the truncated preview.
function prepareRows(history) {
  var values = Array.isArray(history) ? history : []
  var count = Math.min(values.length, maxHistoryEntries)

  var rows = []

  for (var i = 0; i < count; i++) {
    var normalized = normalizeEntry(values[i])
    if (!normalized) continue
    rows.push(prepareEntryRow(normalized, i))
  }

  return rows
}

function rowMatches(row, needle, filter) {
  if (needle && row.searchText.indexOf(needle) < 0) return false
  if (filter === "colors" && !row.color) return false
  if (filter === "links" && row.entryType !== "link") return false
  if (filter === "images" && !row.previewImage) return false
  if (filter === "text" && (row.previewImage || row.color || row.entryType === "link")) return false
  return true
}

function hiddenByPins(row, hiddenKeys) {
  if (!hiddenKeys || !row.matchKeys) return false
  for (var i = 0; i < row.matchKeys.length; i++) {
    if (hiddenKeys[row.matchKeys[i]] === true) return true
  }
  return false
}

function rowLimit(limit) {
  var max = limit === undefined || limit === null ? 50 : Number(limit)
  return isNaN(max) ? 50 : Math.max(0, Math.ceil(max))
}

function displayRows(preparedRows, query, limit, typeFilter, hiddenKeys) {
  var values = Array.isArray(preparedRows) ? preparedRows : []
  var needle = String(query || "").trim().toLowerCase()
  var filter = normalizedTypeFilter(typeFilter)
  var max = rowLimit(limit)
  if (max === 0) return []

  var rows = []
  for (var i = 0; i < values.length; i++) {
    var row = values[i]
    if (hiddenByPins(row, hiddenKeys) || !rowMatches(row, needle, filter)) continue
    rows.push(row)
    if (rows.length >= max) break
  }
  return rows
}

// Full match count for the same query and filter, independent of the display limit.
function matchCount(preparedRows, query, typeFilter, hiddenKeys) {
  var values = Array.isArray(preparedRows) ? preparedRows : []
  var needle = String(query || "").trim().toLowerCase()
  var filter = normalizedTypeFilter(typeFilter)
  var count = 0
  for (var i = 0; i < values.length; i++) {
    if (!hiddenByPins(values[i], hiddenKeys) && rowMatches(values[i], needle, filter)) count++
  }
  return count
}

// Count every list match, but hide history copies only for the displayed list rows.
function displaySections(preparedPins, preparedHistory, query, limit, typeFilter, hiddenKeys, preparedListed) {
  var pins = Array.isArray(preparedPins) ? preparedPins : []
  var needle = String(query || "").trim().toLowerCase()
  var filter = normalizedTypeFilter(typeFilter)
  var pinned = []
  for (var i = 0; i < pins.length; i++) {
    if (rowMatches(pins[i], needle, filter)) pinned.push(pins[i])
  }
  var lists = []
  var listsCount = 0
  var recentHidden = hiddenKeys
  if (needle && preparedListed && preparedListed.length) {
    recentHidden = Object.create(hiddenKeys || null)
    var max = rowLimit(limit)
    for (var l = 0; l < preparedListed.length; l++) {
      var row = preparedListed[l]
      if (!rowMatches(row, needle, filter)) continue
      listsCount++
      if (lists.length >= max) continue
      lists.push(row)
      for (var k = 0; k < row.matchKeys.length; k++) recentHidden[row.matchKeys[k]] = true
    }
  }
  var recent = displayRows(preparedHistory, query, limit, typeFilter, recentHidden)
  var recentCount = matchCount(preparedHistory, query, typeFilter, recentHidden)
  return {
    pinned: pinned,
    lists: lists,
    listsCount: listsCount,
    recent: recent,
    recentCount: recentCount,
    total: pinned.length + listsCount + recentCount
  }
}

function sectionCaption(section, count) {
  var label = section === "pinned" ? "PINNED" : (section === "lists" ? "LISTS" : "RECENT")
  return label + " · " + Math.max(0, Math.floor(Number(count) || 0))
}

function tabCountLabel(shown, total) {
  var count = Math.max(0, Math.floor(Number(total) || 0))
  var visible = Math.max(0, Math.min(count, Math.floor(Number(shown) || 0)))
  return visible < count ? visible + " OF " + count : String(count)
}

function entryCountLabel(shown, total) {
  var count = Math.max(0, Math.floor(Number(total) || 0))
  var noun = count === 1 ? " ENTRY" : " ENTRIES"
  return tabCountLabel(shown, count) + noun
}

var emptyFilterNouns = { text: "text", links: "links", images: "images", colors: "colors" }

function listEmptyText(name, query, typeFilter, itemCount) {
  var listName = String(name || "")
  var count = Math.max(0, Math.floor(Number(itemCount) || 0))
  if (count === 0) {
    return {
      title: listName + " is empty",
      detail: "Press Ctrl+L on any entry to save it here"
    }
  }
  var search = String(query || "")
  if (search.trim()) {
    return { title: "No matches for “" + search + "” in " + listName, detail: "" }
  }
  var filter = normalizedTypeFilter(typeFilter)
  if (Object.prototype.hasOwnProperty.call(emptyFilterNouns, filter)) {
    return { title: "No " + emptyFilterNouns[filter] + " in " + listName, detail: "" }
  }
  return { title: "No entries in " + listName, detail: "" }
}

var entryTypeLabels = { text: "TEXT", oversized: "TEXT", link: "LINK", color: "COLOR", image: "IMAGE", file: "FILE" }

function previewCaption(entryType, position, total, section) {
  var prefix = section === "lists" ? "LISTS " : (section === "pinned" || section === true ? "PINNED " : "")
  var label = Object.prototype.hasOwnProperty.call(entryTypeLabels, entryType) ? entryTypeLabels[entryType] : "TEXT"
  return label + " · " + prefix + Math.max(0, Math.floor(Number(position) || 0))
    + " OF " + Math.max(0, Math.floor(Number(total) || 0))
}

// Pinned entries and named lists share Clipboard Plus's saved-item store file,
// never stock history.
var maxPins = 50
var maxPinNameLength = 120
var maxPinnedAtLength = 64
var pinsFileVersion = 1
var storeFileVersion = 2
var maxPinsFileBytes = maxHistoryFileBytes
var maxLists = 100
var maxListItems = 100
var maxSavedItems = 1000
var maxListNameLength = 40
var reservedListName = "Clipboard"
var storeIdAlphabet = "0123456789abcdefghijklmnopqrstuvwxyz"

// Single-line list names: line breaks and tabs become spaces, every other
// control character is removed, and the result is trimmed without truncation.
function normalizeListName(value) {
  if (typeof value !== "string") return ""
  return value
    .replace(/\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
}

// Single-line display names: line breaks and tabs become spaces, every other
// control character is removed, and the result is trimmed to 120 code units.
function normalizePinName(value) {
  var text = normalizeListName(value)
  if (text.length > maxPinNameLength) {
    text = text.slice(0, maxPinNameLength)
    var last = text.charCodeAt(text.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1)
    text = text.trim()
  }
  return text
}

// A copied file: every non-empty line is a file:// URI, and there is exactly one.
// Prose that merely contains a file:// line is ordinary text.
function singleFilePath(entry) {
  if (!entry || entry.type !== "text" || entry.oversized) return ""
  var lines = String(entry.text || "").split(/\r?\n/)
  var path = ""
  for (var i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue
    var decoded = decodeFileUri(lines[i])
    if (!decoded || path) return ""
    path = decoded
  }
  return path
}

// Stock capture and pinned copies both name images by the SHA-256 of their bytes.
function imageContentHash(path) {
  var match = /\/([0-9a-f]{64})\.[a-z]+$/.exec(String(path || ""))
  return match ? match[1] : ""
}

// Every identity under which an entry can match a pin: its stock entry key; for an
// image also its content hash; for a single copied file also that file's path.
function entryMatchKeys(entry) {
  var key = entryKey(entry)
  if (!key || (entry.type === "text" && entry.oversized)) return []
  var keys = [key]
  if (entry.type === "image") {
    var hash = imageContentHash(entry.path)
    if (hash) keys.push("image-sha256:" + hash)
  } else {
    var path = singleFilePath(entry)
    if (path) keys.push("file:" + path)
  }
  return keys
}

// A pinned image points at Clipboard Plus's own copy; sourcePath keeps the stock
// location it was copied from, so that history entry is recognized even when its
// name is not a content hash.
function pinMatchKeys(pin) {
  if (!pin || !pin.entry) return []
  var keys = entryMatchKeys(pin.entry)
  if (pin.sourcePath && pin.entry.type === "image") keys.push("image:" + pin.sourcePath)
  return keys
}

function pinnedKeySet(pins) {
  var values = Array.isArray(pins) ? pins : []
  var keys = Object.create(null)
  for (var i = 0; i < values.length; i++) {
    var pinKeys = pinMatchKeys(values[i])
    for (var j = 0; j < pinKeys.length; j++) keys[pinKeys[j]] = true
  }
  return keys
}

function keysIntersect(left, right) {
  for (var i = 0; i < left.length; i++) {
    if (right.indexOf(left[i]) >= 0) return true
  }
  return false
}

function pinKey(pin) {
  return pin && pin.entry ? entryKey(pin.entry) : ""
}

function findPinIndex(pins, entry) {
  var values = Array.isArray(pins) ? pins : []
  var normalized = normalizeEntry(entry)
  if (!normalized) return -1
  var keys = entryMatchKeys(normalized)
  for (var i = 0; i < values.length; i++) {
    if (keysIntersect(keys, pinMatchKeys(values[i]))) return i
  }
  return -1
}

function findPinByKey(pins, key) {
  var values = Array.isArray(pins) ? pins : []
  if (!key) return -1
  for (var i = 0; i < values.length; i++) {
    if (pinKey(values[i]) === key) return i
  }
  return -1
}

function validPinPath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= maxImagePathLength
    && path.charAt(0) === "/" && !/[\u0000\r\n]/.test(path)
}

function pinsResult(status, pins) {
  return { status: status, pins: pins || [] }
}

function checkedPin(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { status: "invalid", pin: null, textLength: 0 }
  var checked = checkedEntry(value.entry, false, false)
  if (checked.status !== "ok") return { status: checked.status, pin: null, textLength: 0 }

  var pin = { entry: checked.entry, name: "", pinnedAt: "" }
  if (value.name !== undefined && value.name !== null) {
    if (typeof value.name !== "string") return { status: "invalid", pin: null, textLength: 0 }
    pin.name = normalizePinName(value.name)
  }
  if (typeof value.pinnedAt !== "string" || !value.pinnedAt
      || value.pinnedAt.length > maxPinnedAtLength || /[\u0000-\u001f\u007f]/.test(value.pinnedAt))
    return { status: "invalid", pin: null, textLength: 0 }
  pin.pinnedAt = value.pinnedAt
  if (value.sourcePath !== undefined && value.sourcePath !== null) {
    if (!validPinPath(value.sourcePath) || checked.entry.type !== "image")
      return { status: "invalid", pin: null, textLength: 0 }
    pin.sourcePath = value.sourcePath
  }
  return { status: "ok", pin: pin, textLength: checked.textLength }
}

// Same entry validation and limits as history, plus the pin count, required
// fields, and unique identities. Nothing is dropped or repaired silently.
function validatePins(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || value.version !== pinsFileVersion || !Array.isArray(value.pins))
    return pinsResult("invalid")
  if (value.pins.length > maxPins) return pinsResult("oversized")

  var pins = []
  var seen = Object.create(null)
  var aggregateTextLength = 0
  for (var i = 0; i < value.pins.length; i++) {
    var result = checkedPin(value.pins[i])
    if (result.status !== "ok") return pinsResult(result.status)
    if (result.textLength > maxAggregateTextLength - aggregateTextLength) return pinsResult("oversized")
    aggregateTextLength += result.textLength
    var keys = pinMatchKeys(result.pin)
    for (var j = 0; j < keys.length; j++) {
      if (seen[keys[j]] === true) return pinsResult("invalid")
    }
    for (j = 0; j < keys.length; j++) seen[keys[j]] = true
    pins.push(result.pin)
  }
  return pinsResult("ok", pins)
}

function parsePins(raw) {
  // The caller handles a missing file (no pins). An existing file must hold a
  // complete pins document; an empty or blank one is refused, never replaced.
  var source = String(raw === undefined || raw === null ? "" : raw)
  if (utf8ByteLength(source) > maxPinsFileBytes) return pinsResult("oversized")
  try {
    return validatePins(JSON.parse(source))
  } catch (e) {
    return pinsResult("invalid")
  }
}

function storedEntry(entry) {
  if (entry.type === "text") return { type: "text", text: entry.text }
  var image = { type: "image", path: entry.path, mime: entry.mime }
  if (entry.capturedAt !== undefined) image.capturedAt = entry.capturedAt
  return image
}

function validTimestamp(value) {
  return typeof value === "string" && value.length > 0
    && value.length <= maxPinnedAtLength && !/[\u0000-\u001f\u007f]/.test(value)
}

function validStoreId(id) {
  return typeof id === "string" && /^[a-z][a-z0-9]{1,15}$/.test(id)
}

function storeIdSet(store) {
  var ids = Object.create(null)
  if (!store || typeof store !== "object") return ids
  var items = Array.isArray(store.items) ? store.items : []
  var lists = Array.isArray(store.lists) ? store.lists : []
  for (var i = 0; i < items.length; i++) {
    if (items[i] && typeof items[i].id === "string") ids[items[i].id] = true
  }
  for (var j = 0; j < lists.length; j++) {
    if (lists[j] && typeof lists[j].id === "string") ids[lists[j].id] = true
  }
  return ids
}

function nextStoreId(prefix, taken) {
  var id = ""
  while (!id || taken[id] === true) {
    id = prefix
    for (var i = 0; i < 7; i++) {
      id += storeIdAlphabet.charAt(Math.floor(Math.random() * storeIdAlphabet.length))
    }
  }
  return id
}

function emptyStore() {
  return { items: [], pinned: [], lists: [] }
}

function listNameStatus(store, name, exceptListId) {
  if (typeof name !== "string") return "name-empty"
  var normalized = normalizeListName(name)
  if (!normalized) return "name-empty"
  if (normalized.length > maxListNameLength) return "name-too-long"
  var lower = normalized.toLowerCase()
  if (lower === reservedListName.toLowerCase()) return "name-reserved"
  var lists = store && typeof store === "object" && Array.isArray(store.lists) ? store.lists : []
  var skipId = typeof exceptListId === "string" ? exceptListId : ""
  for (var i = 0; i < lists.length; i++) {
    var list = lists[i]
    if (!list || typeof list !== "object") continue
    if (skipId && list.id === skipId) continue
    if (typeof list.name === "string" && normalizeListName(list.name).toLowerCase() === lower)
      return "name-taken"
  }
  return "ok"
}

function checkedItemFields(entryValue, nameValue, savedAtValue, sourcePathValue) {
  var checked = checkedEntry(entryValue, false, false)
  if (checked.status !== "ok") return { status: checked.status, item: null, textLength: 0 }

  var name = ""
  if (nameValue !== undefined && nameValue !== null) {
    if (typeof nameValue !== "string") return { status: "invalid", item: null, textLength: 0 }
    name = normalizePinName(nameValue)
  }
  if (!validTimestamp(savedAtValue))
    return { status: "invalid", item: null, textLength: 0 }

  var item = { entry: checked.entry, name: name, savedAt: savedAtValue }
  if (sourcePathValue !== undefined && sourcePathValue !== null) {
    if (!validPinPath(sourcePathValue) || checked.entry.type !== "image")
      return { status: "invalid", item: null, textLength: 0 }
    item.sourcePath = sourcePathValue
  }
  return { status: "ok", item: item, textLength: checked.textLength }
}

function checkedSavedItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !validStoreId(value.id))
    return { status: "invalid", item: null, textLength: 0 }
  var fields = checkedItemFields(value.entry, value.name, value.savedAt, value.sourcePath)
  if (fields.status !== "ok") return fields
  var item = {
    id: value.id,
    entry: fields.item.entry,
    name: fields.item.name,
    savedAt: fields.item.savedAt
  }
  if (fields.item.sourcePath) item.sourcePath = fields.item.sourcePath
  return { status: "ok", item: item, textLength: fields.textLength }
}

// Strict version-2 store validation: required shape, unique item/list IDs, unique
// match keys across items, valid references without duplicates per array, every
// item referenced at least once, valid normalized list names, and all limits.
function validateStoreWithMetrics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || value.version !== storeFileVersion
      || !Array.isArray(value.items)
      || !Array.isArray(value.pinned)
      || !Array.isArray(value.lists))
    return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }

  if (value.items.length > maxSavedItems
      || value.pinned.length > maxPins
      || value.lists.length > maxLists)
    return { status: "oversized", store: emptyStore(), aggregateTextLength: 0 }

  var items = []
  var itemsById = Object.create(null)
  var seenIds = Object.create(null)
  var seenKeys = Object.create(null)
  var aggregateTextLength = 0

  for (var i = 0; i < value.items.length; i++) {
    var checked = checkedSavedItem(value.items[i])
    if (checked.status !== "ok")
      return { status: checked.status, store: emptyStore(), aggregateTextLength: 0 }
    if (seenIds[checked.item.id] === true)
      return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
    if (checked.textLength > maxAggregateTextLength - aggregateTextLength)
      return { status: "oversized", store: emptyStore(), aggregateTextLength: 0 }
    aggregateTextLength += checked.textLength

    var keys = pinMatchKeys(checked.item)
    for (var k = 0; k < keys.length; k++) {
      if (seenKeys[keys[k]] === true)
        return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
    }
    for (k = 0; k < keys.length; k++) seenKeys[keys[k]] = true

    seenIds[checked.item.id] = true
    itemsById[checked.item.id] = checked.item
    items.push(checked.item)
  }

  var pinned = []
  var pinnedSeen = Object.create(null)
  var referenced = Object.create(null)
  for (var p = 0; p < value.pinned.length; p++) {
    var pinId = value.pinned[p]
    if (typeof pinId !== "string" || !itemsById[pinId] || pinnedSeen[pinId] === true)
      return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
    pinnedSeen[pinId] = true
    referenced[pinId] = true
    pinned.push(pinId)
  }

  var lists = []
  var seenListNames = Object.create(null)
  var reservedLower = reservedListName.toLowerCase()
  for (var l = 0; l < value.lists.length; l++) {
    var rawList = value.lists[l]
    if (!rawList || typeof rawList !== "object" || Array.isArray(rawList)
        || !validStoreId(rawList.id) || seenIds[rawList.id] === true
        || typeof rawList.name !== "string"
        || !validTimestamp(rawList.createdAt)
        || !Array.isArray(rawList.items))
      return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }

    var normalizedName = normalizeListName(rawList.name)
    var lowerName = normalizedName.toLowerCase()
    if (rawList.name !== normalizedName
        || normalizedName.length === 0
        || normalizedName.length > maxListNameLength
        || lowerName === reservedLower
        || seenListNames[lowerName] === true)
      return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }

    if (rawList.items.length > maxListItems)
      return { status: "oversized", store: emptyStore(), aggregateTextLength: 0 }

    var listItemIds = []
    var listSeen = Object.create(null)
    for (var m = 0; m < rawList.items.length; m++) {
      var listItemId = rawList.items[m]
      if (typeof listItemId !== "string" || !itemsById[listItemId] || listSeen[listItemId] === true)
        return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
      listSeen[listItemId] = true
      referenced[listItemId] = true
      listItemIds.push(listItemId)
    }

    seenIds[rawList.id] = true
    seenListNames[lowerName] = true
    lists.push({
      id: rawList.id,
      name: normalizedName,
      createdAt: rawList.createdAt,
      items: listItemIds
    })
  }

  for (var r = 0; r < items.length; r++) {
    if (referenced[items[r].id] !== true)
      return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
  }

  return {
    status: "ok",
    store: { items: items, pinned: pinned, lists: lists },
    aggregateTextLength: aggregateTextLength
  }
}

function validateStore(value) {
  var result = validateStoreWithMetrics(value)
  return { status: result.status, store: result.store }
}

function validateInMemoryStore(store) {
  if (!store || typeof store !== "object" || Array.isArray(store))
    return { status: "invalid", store: emptyStore(), aggregateTextLength: 0 }
  return validateStoreWithMetrics({
    version: storeFileVersion,
    items: store.items,
    pinned: store.pinned,
    lists: store.lists
  })
}

function parseStoreResult(status, store, migrated) {
  return {
    status: status,
    store: status === "ok" ? store : emptyStore(),
    migrated: status === "ok" && migrated === true
  }
}

function parseStore(raw) {
  var source = String(raw === undefined || raw === null ? "" : raw)
  if (utf8ByteLength(source) > maxPinsFileBytes) return parseStoreResult("oversized")
  var parsed
  try {
    parsed = JSON.parse(source)
  } catch (e) {
    return parseStoreResult("invalid")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return parseStoreResult("invalid")
  if (parsed.version === pinsFileVersion) {
    var v1 = validatePins(parsed)
    if (v1.status !== "ok") return parseStoreResult(v1.status)
    var items = []
    var pinned = []
    for (var i = 0; i < v1.pins.length; i++) {
      var pin = v1.pins[i]
      var id = "i" + (i + 1)
      var item = {
        id: id,
        entry: pin.entry,
        name: pin.name,
        savedAt: pin.pinnedAt
      }
      if (pin.sourcePath) item.sourcePath = pin.sourcePath
      items.push(item)
      pinned.push(id)
    }
    return parseStoreResult("ok", { items: items, pinned: pinned, lists: [] }, true)
  }
  if (parsed.version === storeFileVersion) {
    var v2 = validateStore(parsed)
    return parseStoreResult(v2.status, v2.store, false)
  }
  return parseStoreResult("invalid")
}

function serializeStore(store) {
  if (!store || typeof store !== "object" || Array.isArray(store)
      || !Array.isArray(store.items)
      || !Array.isArray(store.pinned)
      || !Array.isArray(store.lists))
    return { status: "invalid", text: "", store: store }

  var referenced = Object.create(null)
  for (var p = 0; p < store.pinned.length; p++) {
    if (typeof store.pinned[p] === "string") referenced[store.pinned[p]] = true
  }
  for (var l = 0; l < store.lists.length; l++) {
    var rawList = store.lists[l]
    if (!rawList || typeof rawList !== "object" || Array.isArray(rawList) || !Array.isArray(rawList.items))
      return { status: "invalid", text: "", store: store }
    for (var m = 0; m < rawList.items.length; m++) {
      if (typeof rawList.items[m] === "string") referenced[rawList.items[m]] = true
    }
  }

  var keptItems = []
  var seenIds = Object.create(null)
  var seenKeys = Object.create(null)
  for (var i = 0; i < store.items.length; i++) {
    var checked = checkedSavedItem(store.items[i])
    if (checked.status !== "ok") return { status: checked.status, text: "", store: store }
    if (seenIds[checked.item.id] === true) return { status: "invalid", text: "", store: store }
    seenIds[checked.item.id] = true
    var keys = pinMatchKeys(checked.item)
    for (var k = 0; k < keys.length; k++) {
      if (seenKeys[keys[k]] === true) return { status: "invalid", text: "", store: store }
    }
    for (k = 0; k < keys.length; k++) seenKeys[keys[k]] = true
    if (referenced[checked.item.id] === true) keptItems.push(checked.item)
  }

  var validated = validateStore({
    version: storeFileVersion,
    items: keptItems,
    pinned: store.pinned,
    lists: store.lists
  })
  if (validated.status !== "ok") return { status: validated.status, text: "", store: store }

  var storedItems = []
  for (var s = 0; s < validated.store.items.length; s++) {
    var item = validated.store.items[s]
    var storedItem = { id: item.id, entry: storedEntry(item.entry) }
    if (item.name) storedItem.name = item.name
    storedItem.savedAt = item.savedAt
    if (item.sourcePath) storedItem.sourcePath = item.sourcePath
    storedItems.push(storedItem)
  }

  var storedLists = []
  for (var sl = 0; sl < validated.store.lists.length; sl++) {
    var list = validated.store.lists[sl]
    storedLists.push({
      id: list.id,
      name: list.name,
      createdAt: list.createdAt,
      items: list.items.slice()
    })
  }

  var text = JSON.stringify({
    version: storeFileVersion,
    items: storedItems,
    pinned: validated.store.pinned,
    lists: storedLists
  }, null, 2) + "\n"
  if (utf8ByteLength(text) > maxPinsFileBytes)
    return { status: "oversized", text: "", store: store }
  return { status: "ok", text: text, store: validated.store }
}

function isConflictName(name) {
  return typeof name === "string" && /^saved-items\.sync-conflict-[0-9]{8}-[0-9]{6}-[A-Z2-7]{7}\.json$/.test(name)
}

function storeImageNames(store, directory) {
  var names = []
  var seen = Object.create(null)
  store.items.forEach(function(item) {
    var name = item.entry.type === "image" && privateImageName(item.entry.path, directory)
    if (name && !seen[name]) {
      names.push(name)
      seen[name] = true
    }
  })
  return names
}

function privateImageName(path, directory) {
  var prefix = directory.replace(/\/+$/, "") + "/"
  if (typeof path !== "string" || path.indexOf(prefix) !== 0) return ""
  var name = path.slice(prefix.length)
  return /^[0-9a-f]{64}\.(png|jpg|jpeg|webp|gif|bmp|tif|tiff)$/.test(name) ? name : ""
}

function rerootImagePaths(store, fromDir, toDir) {
  var destination = toDir.replace(/\/+$/, "")
  var movedPaths = Object.create(null)
  var changed = false
  var items = store.items.map(function(item) {
    var name = item.entry.type === "image" && privateImageName(item.entry.path, fromDir)
    if (!name) return item
    changed = true
    var path = destination + "/" + name
    movedPaths[path] = item.id
    return Object.assign({}, item, {entry: Object.assign({}, item.entry, {path: path})})
  })
  if (!changed) return store
  // A newly rooted path can occupy another saved image's optional history alias.
  items.forEach(function(item, index) {
    var owner = movedPaths[item.sourcePath]
    if (owner && owner !== item.id) {
      items[index] = Object.assign({}, item)
      delete items[index].sourcePath
    }
  })
  return Object.assign({}, store, {items: items})
}

function mergeStores(base, other) {
  // Validation supplies independent, normalized arrays for the candidate. Never
  // expose a partially merged store, including when remapped references hit a cap.
  var left = validateInMemoryStore(base)
  var right = validateInMemoryStore(other)
  function refused(status) { return { status: status, store: base } }
  if (left.status !== "ok") return refused(left.status)
  if (right.status !== "ok") return refused(right.status)
  var merged = left.store
  var incoming = right.store
  var taken = storeIdSet(merged)
  var reserved = Object.assign(Object.create(null), taken, storeIdSet(incoming))
  function availableId(id, prefix) {
    if (taken[id]) id = nextStoreId(prefix, reserved)
    taken[id] = true
    reserved[id] = true
    return id
  }

  var changed = false
  var byKey = Object.create(null)
  var remap = Object.create(null)
  var imageAliases = Object.create(null)
  var textLength = left.aggregateTextLength
  // Only entry keys participate in merging. An image's sourcePath is a
  // history lookup alias and may have pointed at different bytes on each host.
  function indexItem(item) {
    entryMatchKeys(item.entry).forEach(function(key) { byKey[key] = item })
    if (item.sourcePath) imageAliases["image:" + item.sourcePath] = item
  }
  merged.items.forEach(indexItem)
  for (var i = 0; i < incoming.items.length; i++) {
    var item = incoming.items[i]
    var originalId = item.id
    var keys = entryMatchKeys(item.entry)
    var match = null
    for (var k = 0; k < keys.length && !match; k++) match = byKey[keys[k]]
    if (match) {
      if (!match.name && item.name) {
        match.name = item.name
        changed = true
      }
      remap[originalId] = match.id
    } else {
      if (item.entry.type === "image") {
        var pathKey = entryKey(item.entry)
        var aliasOwner = imageAliases[pathKey]
        if (aliasOwner) {
          delete aliasOwner.sourcePath
          delete imageAliases[pathKey]
        }
        if (item.sourcePath) {
          var alias = "image:" + item.sourcePath
          var sharedOwner = imageAliases[alias]
          if (sharedOwner) {
            // Two different images claim one history path, so it identifies neither.
            // Keeping it on either item would match (and delete) the wrong history copy.
            delete sharedOwner.sourcePath
            delete imageAliases[alias]
            delete item.sourcePath
          } else if (byKey[alias]) delete item.sourcePath
        }
      }
      indexItem(item)
      item.id = availableId(originalId, "i")
      merged.items.push(item)
      if (item.entry.type === "text") textLength += item.entry.text.length
      remap[originalId] = item.id
      changed = true
    }
  }
  if (merged.items.length > maxSavedItems) return refused("items-full")
  if (textLength > maxAggregateTextLength) return refused("aggregate-text-limit")

  function appendExtra(target, source) {
    var seen = Object.create(null)
    target.forEach(function(id) { seen[id] = true })
    source.forEach(function(id) {
      var mapped = remap[id]
      if (!seen[mapped]) {
        target.push(mapped)
        seen[mapped] = true
        changed = true
      }
    })
  }
  appendExtra(merged.pinned, incoming.pinned)
  if (merged.pinned.length > maxPins) return refused("pins-full")
  var byId = Object.create(null)
  var byName = Object.create(null)
  merged.lists.forEach(function(list) {
    byId[list.id] = byName[list.name.toLowerCase()] = list
  })
  // Reserve every ID match before an earlier name match can claim its list.
  var usedNames = Object.create(null)
  merged.lists.concat(incoming.lists).forEach(function(list) { usedNames[list.name.toLowerCase()] = true })
  incoming.lists.forEach(function(list) {
    if (byId[list.id]) delete byName[byId[list.id].name.toLowerCase()]
  })
  for (var l = 0; l < incoming.lists.length; l++) {
    var list = incoming.lists[l]
    var target = byId[list.id] || byName[list.name.toLowerCase()]
    if (!target) {
      var name = list.name
      if (listNameStatus(merged, name) === "name-taken") {
        var number = 2
        do {
          var suffix = " " + number++
          var stem = list.name.slice(0, maxListNameLength - suffix.length).replace(/[\uD800-\uDBFF]$/, "").trim()
          name = stem + suffix
        } while (usedNames[name.toLowerCase()])
        usedNames[name.toLowerCase()] = true
      }
      target = { id: availableId(list.id, "l"), name: name, createdAt: list.createdAt, items: [] }
      merged.lists.push(target)
      changed = true
    }
    appendExtra(target.items, list.items)
    if (target.items.length > maxListItems) return refused("list-full")
  }
  if (merged.lists.length > maxLists) return refused("lists-full")
  if (!changed) return { status: "noop", store: base }
  var serialized = serializeStore(merged)
  if (serialized.status !== "ok")
    return refused(serialized.status === "oversized" ? "file-size-limit" : serialized.status)
  return { status: "ok", store: serialized.store }
}

function storePins(store) {
  if (!store || typeof store !== "object" || !Array.isArray(store.items) || !Array.isArray(store.pinned))
    return []
  var byId = Object.create(null)
  for (var i = 0; i < store.items.length; i++) {
    var item = store.items[i]
    if (item && typeof item.id === "string") byId[item.id] = item
  }
  var pins = []
  for (var j = 0; j < store.pinned.length; j++) {
    var found = byId[store.pinned[j]]
    if (found) pins.push(found)
  }
  return pins
}

function findSavedItem(store, entry) {
  if (!store || typeof store !== "object" || !Array.isArray(store.items)) return ""
  var normalized = normalizeEntry(entry)
  if (!normalized) return ""
  var keys = entryMatchKeys(normalized)
  if (keys.length === 0) return ""
  for (var i = 0; i < store.items.length; i++) {
    var item = store.items[i]
    if (item && typeof item.id === "string" && keysIntersect(keys, pinMatchKeys(item)))
      return item.id
  }
  return ""
}

function matchingStoreItem(items, keys) {
  for (var i = 0; i < items.length; i++) {
    if (keysIntersect(keys, pinMatchKeys(items[i]))) return items[i]
  }
  return null
}

function dropUnreferencedFromStore(items, pinned, lists) {
  var referenced = Object.create(null)
  for (var p = 0; p < pinned.length; p++) referenced[pinned[p]] = true
  for (var l = 0; l < lists.length; l++) {
    var listItems = lists[l].items
    for (var m = 0; m < listItems.length; m++) referenced[listItems[m]] = true
  }
  var kept = []
  for (var i = 0; i < items.length; i++) {
    if (referenced[items[i].id] === true) kept.push(items[i])
  }
  return kept
}

// Only newly created items infer a name. Reloading or reusing an unnamed
// saved item must preserve the user's choice to clear it.
function newItemName(item) {
  if (item.name) return item.name
  var link = markdownLink(item.entry.text)
  return link ? normalizePinName(link.label) : ""
}

// Newest first. Oversized placeholders cannot be pinned: their payload is not retained.
function pinEntry(store, entry, options) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store, itemId: "" }
  var settings = options || {}
  var taken = storeIdSet(current.store)
  if (settings.id !== undefined && (!validStoreId(settings.id) || taken[settings.id] === true))
    return { status: "invalid", store: store, itemId: "" }

  var fields = checkedItemFields(entry, settings.name, settings.savedAt, settings.sourcePath)
  if (fields.status !== "ok") return { status: fields.status, store: store, itemId: "" }

  var keys = pinMatchKeys(fields.item)
  var existing = matchingStoreItem(current.store.items, keys)
  if (existing) {
    if (current.store.pinned.indexOf(existing.id) >= 0)
      return { status: "duplicate", store: store, itemId: "" }
    if (current.store.pinned.length >= maxPins)
      return { status: "full", store: store, itemId: "" }
    return {
      status: "ok",
      store: {
        items: current.store.items,
        pinned: [existing.id].concat(current.store.pinned),
        lists: current.store.lists
      },
      itemId: existing.id
    }
  }

  if (current.store.pinned.length >= maxPins)
    return { status: "full", store: store, itemId: "" }
  if (current.store.items.length >= maxSavedItems)
    return { status: "items-full", store: store, itemId: "" }
  if (fields.textLength > maxAggregateTextLength - current.aggregateTextLength)
    return { status: "oversized", store: store, itemId: "" }

  var itemId = settings.id !== undefined ? settings.id : nextStoreId("i", taken)
  var item = {
    id: itemId,
    entry: fields.item.entry,
    name: newItemName(fields.item),
    savedAt: fields.item.savedAt
  }
  if (fields.item.sourcePath) item.sourcePath = fields.item.sourcePath

  return {
    status: "ok",
    store: {
      items: [item].concat(current.store.items),
      pinned: [itemId].concat(current.store.pinned),
      lists: current.store.lists
    },
    itemId: itemId
  }
}

function pinItem(store, itemId) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof itemId !== "string" || !itemId) return { status: "missing", store: store }
  var found = false
  for (var i = 0; i < current.store.items.length; i++) {
    if (current.store.items[i].id === itemId) {
      found = true
      break
    }
  }
  if (!found) return { status: "missing", store: store }
  if (current.store.pinned.indexOf(itemId) >= 0) return { status: "duplicate", store: store }
  if (current.store.pinned.length >= maxPins) return { status: "full", store: store }
  return {
    status: "ok",
    store: {
      items: current.store.items,
      pinned: [itemId].concat(current.store.pinned),
      lists: current.store.lists
    }
  }
}

function unpinItem(store, itemId) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof itemId !== "string" || !itemId) return { status: "missing", store: store }
  var pinIndex = current.store.pinned.indexOf(itemId)
  if (pinIndex < 0) return { status: "missing", store: store }
  var nextPinned = current.store.pinned.slice(0, pinIndex).concat(current.store.pinned.slice(pinIndex + 1))
  var nextItems = dropUnreferencedFromStore(current.store.items, nextPinned, current.store.lists)
  return {
    status: "ok",
    store: {
      items: nextItems,
      pinned: nextPinned,
      lists: current.store.lists
    }
  }
}

// An empty name restores the default title. The payload never changes.
function renameItem(store, itemId, name) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof itemId !== "string" || !itemId) return { status: "missing", store: store }
  var target = -1
  for (var i = 0; i < current.store.items.length; i++) {
    if (current.store.items[i].id === itemId) {
      target = i
      break
    }
  }
  if (target < 0) return { status: "missing", store: store }
  var existing = current.store.items[target]
  var updated = {
    id: existing.id,
    entry: existing.entry,
    name: normalizePinName(name),
    savedAt: existing.savedAt
  }
  if (existing.sourcePath) updated.sourcePath = existing.sourcePath
  var nextItems = current.store.items.slice()
  nextItems[target] = updated
  return {
    status: "ok",
    store: {
      items: nextItems,
      pinned: current.store.pinned,
      lists: current.store.lists
    }
  }
}

function createList(store, name, options) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store, listId: "" }
  var nameStatus = listNameStatus(current.store, name)
  if (nameStatus !== "ok") return { status: nameStatus, store: store, listId: "" }

  var settings = options || {}
  if (!validTimestamp(settings.createdAt))
    return { status: "invalid", store: store, listId: "" }
  var taken = storeIdSet(current.store)
  if (settings.id !== undefined && (!validStoreId(settings.id) || taken[settings.id] === true))
    return { status: "invalid", store: store, listId: "" }
  if (current.store.lists.length >= maxLists)
    return { status: "lists-full", store: store, listId: "" }

  var listId = settings.id !== undefined ? settings.id : nextStoreId("l", taken)
  var created = {
    id: listId,
    name: normalizeListName(name),
    createdAt: settings.createdAt,
    items: []
  }
  return {
    status: "ok",
    store: {
      items: current.store.items,
      pinned: current.store.pinned,
      lists: current.store.lists.concat([created])
    },
    listId: listId
  }
}

// Only the list array changes. Reject stale, incomplete, or duplicate ids.
function setListOrder(store, orderedIds) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  var lists = current.store.lists
  if (!Array.isArray(orderedIds) || orderedIds.length !== lists.length)
    return { status: "invalid", store: store }
  var remaining = Object.create(null)
  for (var i = 0; i < lists.length; i++) remaining[lists[i].id] = lists[i]
  var ordered = []
  for (var j = 0; j < orderedIds.length; j++) {
    var id = orderedIds[j]
    if (typeof id !== "string" || !remaining[id]) return { status: "invalid", store: store }
    ordered.push(remaining[id])
    delete remaining[id]
  }
  return { status: "ok", store: { items: current.store.items, pinned: current.store.pinned, lists: ordered } }
}

function movedListOrder(ids, listId, delta) {
  var from = ids.indexOf(listId)
  var to = from + delta
  if ((delta !== -1 && delta !== 1) || from < 0 || to < 0 || to >= ids.length) return ids
  var moved = ids.slice()
  moved[from] = ids[to]
  moved[to] = listId
  return moved
}

function renameList(store, listId, name) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof listId !== "string" || !listId) return { status: "missing", store: store }
  var target = -1
  for (var i = 0; i < current.store.lists.length; i++) {
    if (current.store.lists[i].id === listId) {
      target = i
      break
    }
  }
  if (target < 0) return { status: "missing", store: store }
  var nameStatus = listNameStatus(current.store, name, listId)
  if (nameStatus !== "ok") return { status: nameStatus, store: store }

  var existing = current.store.lists[target]
  var nextLists = current.store.lists.slice()
  nextLists[target] = {
    id: existing.id,
    name: normalizeListName(name),
    createdAt: existing.createdAt,
    items: existing.items.slice()
  }
  return {
    status: "ok",
    store: {
      items: current.store.items,
      pinned: current.store.pinned,
      lists: nextLists
    }
  }
}

function deleteList(store, listId) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof listId !== "string" || !listId) return { status: "missing", store: store }
  var target = -1
  for (var i = 0; i < current.store.lists.length; i++) {
    if (current.store.lists[i].id === listId) {
      target = i
      break
    }
  }
  if (target < 0) return { status: "missing", store: store }
  var nextLists = current.store.lists.slice(0, target).concat(current.store.lists.slice(target + 1))
  var nextItems = dropUnreferencedFromStore(current.store.items, current.store.pinned, nextLists)
  return {
    status: "ok",
    store: {
      items: nextItems,
      pinned: current.store.pinned,
      lists: nextLists
    }
  }
}

function listDeletionCounts(store, listId) {
  var empty = { total: 0, dropped: 0, kept: 0 }
  if (!store || typeof store !== "object" || !Array.isArray(store.lists) || typeof listId !== "string" || !listId)
    return empty
  var target = null
  var otherReferenced = Object.create(null)
  var pinned = Array.isArray(store.pinned) ? store.pinned : []
  for (var p = 0; p < pinned.length; p++) {
    if (typeof pinned[p] === "string") otherReferenced[pinned[p]] = true
  }
  for (var l = 0; l < store.lists.length; l++) {
    var list = store.lists[l]
    if (!list || typeof list !== "object" || !Array.isArray(list.items)) continue
    if (list.id === listId) {
      target = list
      continue
    }
    for (var m = 0; m < list.items.length; m++) {
      if (typeof list.items[m] === "string") otherReferenced[list.items[m]] = true
    }
  }
  if (!target) return empty
  var total = 0
  var kept = 0
  var seenTarget = Object.create(null)
  for (var i = 0; i < target.items.length; i++) {
    var id = target.items[i]
    if (typeof id !== "string" || seenTarget[id] === true) continue
    seenTarget[id] = true
    total++
    if (otherReferenced[id] === true) kept++
  }
  return {
    total: total,
    dropped: total - kept,
    kept: kept
  }
}

function addEntryToList(store, listId, entry, options) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store, itemId: "" }
  if (typeof listId !== "string" || !listId) return { status: "missing", store: store, itemId: "" }
  var listIndex = -1
  for (var l = 0; l < current.store.lists.length; l++) {
    if (current.store.lists[l].id === listId) {
      listIndex = l
      break
    }
  }
  if (listIndex < 0) return { status: "missing", store: store, itemId: "" }

  var settings = options || {}
  var taken = storeIdSet(current.store)
  if (settings.id !== undefined && (!validStoreId(settings.id) || taken[settings.id] === true))
    return { status: "invalid", store: store, itemId: "" }

  var fields = checkedItemFields(entry, settings.name, settings.savedAt, settings.sourcePath)
  if (fields.status !== "ok") return { status: fields.status, store: store, itemId: "" }

  var targetList = current.store.lists[listIndex]
  var keys = pinMatchKeys(fields.item)
  var existing = matchingStoreItem(current.store.items, keys)
  if (existing) {
    if (targetList.items.indexOf(existing.id) >= 0)
      return { status: "duplicate", store: store, itemId: "" }
    if (targetList.items.length >= maxListItems)
      return { status: "list-full", store: store, itemId: "" }
    var reusedLists = current.store.lists.slice()
    reusedLists[listIndex] = {
      id: targetList.id,
      name: targetList.name,
      createdAt: targetList.createdAt,
      items: [existing.id].concat(targetList.items)
    }
    return {
      status: "ok",
      store: {
        items: current.store.items,
        pinned: current.store.pinned,
        lists: reusedLists
      },
      itemId: existing.id
    }
  }

  if (targetList.items.length >= maxListItems)
    return { status: "list-full", store: store, itemId: "" }
  if (current.store.items.length >= maxSavedItems)
    return { status: "items-full", store: store, itemId: "" }
  if (fields.textLength > maxAggregateTextLength - current.aggregateTextLength)
    return { status: "oversized", store: store, itemId: "" }

  var itemId = settings.id !== undefined ? settings.id : nextStoreId("i", taken)
  var item = {
    id: itemId,
    entry: fields.item.entry,
    name: newItemName(fields.item),
    savedAt: fields.item.savedAt
  }
  if (fields.item.sourcePath) item.sourcePath = fields.item.sourcePath

  var nextLists = current.store.lists.slice()
  nextLists[listIndex] = {
    id: targetList.id,
    name: targetList.name,
    createdAt: targetList.createdAt,
    items: [itemId].concat(targetList.items)
  }
  return {
    status: "ok",
    store: {
      items: [item].concat(current.store.items),
      pinned: current.store.pinned,
      lists: nextLists
    },
    itemId: itemId
  }
}

function addItemToList(store, listId, itemId) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof listId !== "string" || !listId || typeof itemId !== "string" || !itemId)
    return { status: "missing", store: store }
  var listIndex = -1
  for (var l = 0; l < current.store.lists.length; l++) {
    if (current.store.lists[l].id === listId) {
      listIndex = l
      break
    }
  }
  if (listIndex < 0) return { status: "missing", store: store }
  var itemExists = false
  for (var i = 0; i < current.store.items.length; i++) {
    if (current.store.items[i].id === itemId) {
      itemExists = true
      break
    }
  }
  if (!itemExists) return { status: "missing", store: store }

  var targetList = current.store.lists[listIndex]
  if (targetList.items.indexOf(itemId) >= 0) return { status: "duplicate", store: store }
  if (targetList.items.length >= maxListItems) return { status: "list-full", store: store }

  var nextLists = current.store.lists.slice()
  nextLists[listIndex] = {
    id: targetList.id,
    name: targetList.name,
    createdAt: targetList.createdAt,
    items: [itemId].concat(targetList.items)
  }
  return {
    status: "ok",
    store: {
      items: current.store.items,
      pinned: current.store.pinned,
      lists: nextLists
    }
  }
}

function removeFromList(store, listId, itemId) {
  var current = validateInMemoryStore(store)
  if (current.status !== "ok") return { status: current.status, store: store }
  if (typeof listId !== "string" || !listId || typeof itemId !== "string" || !itemId)
    return { status: "missing", store: store }
  var listIndex = -1
  for (var l = 0; l < current.store.lists.length; l++) {
    if (current.store.lists[l].id === listId) {
      listIndex = l
      break
    }
  }
  if (listIndex < 0) return { status: "missing", store: store }

  var targetList = current.store.lists[listIndex]
  var itemIndex = targetList.items.indexOf(itemId)
  if (itemIndex < 0) return { status: "missing", store: store }

  var nextListItems = targetList.items.slice(0, itemIndex).concat(targetList.items.slice(itemIndex + 1))
  var nextLists = current.store.lists.slice()
  nextLists[listIndex] = {
    id: targetList.id,
    name: targetList.name,
    createdAt: targetList.createdAt,
    items: nextListItems
  }
  var nextItems = dropUnreferencedFromStore(current.store.items, current.store.pinned, nextLists)
  return {
    status: "ok",
    store: {
      items: nextItems,
      pinned: current.store.pinned,
      lists: nextLists
    }
  }
}

function itemListIds(store, itemId) {
  if (!store || typeof store !== "object" || !Array.isArray(store.lists) || typeof itemId !== "string" || !itemId)
    return []
  var ids = []
  for (var i = 0; i < store.lists.length; i++) {
    var list = store.lists[i]
    if (list && Array.isArray(list.items) && list.items.indexOf(itemId) >= 0) ids.push(list.id)
  }
  return ids
}

function findSavedItemById(store, itemId) {
  if (!store || typeof store !== "object" || !Array.isArray(store.items)
      || typeof itemId !== "string" || !itemId)
    return null
  for (var i = 0; i < store.items.length; i++) {
    var item = store.items[i]
    if (item && item.id === itemId) return item
  }
  return null
}

function findList(store, listId) {
  if (!store || typeof store !== "object" || !Array.isArray(store.lists)
      || typeof listId !== "string" || !listId)
    return null
  for (var i = 0; i < store.lists.length; i++) {
    var list = store.lists[i]
    if (list && list.id === listId) return list
  }
  return null
}

function listItems(store, listId) {
  if (!store || typeof store !== "object" || !Array.isArray(store.items))
    return []
  var target = findList(store, listId)
  if (!target || !Array.isArray(target.items)) return []
  var byId = Object.create(null)
  for (var j = 0; j < store.items.length; j++) {
    var item = store.items[j]
    if (item && typeof item.id === "string") byId[item.id] = item
  }
  var items = []
  for (var k = 0; k < target.items.length; k++) {
    var found = byId[target.items[k]]
    if (found) items.push(found)
  }
  return items
}

// The private image copy a saved item owns, if any. Copied file URIs stay text and own nothing.
function pinImagePath(pin) {
  return pin && pin.entry && pin.entry.type === "image" ? String(pin.entry.path || "") : ""
}

function storeImageReferenced(store, path) {
  if (!path || typeof path !== "string" || !store || typeof store !== "object" || !Array.isArray(store.items))
    return false
  for (var i = 0; i < store.items.length; i++) {
    if (pinImagePath(store.items[i]) === path) return true
  }
  return false
}

function releasedImagePaths(before, after) {
  if (!before || typeof before !== "object" || !Array.isArray(before.items)
      || !after || typeof after !== "object" || !Array.isArray(after.items))
    return []
  var paths = []
  var seen = Object.create(null)
  for (var i = 0; i < before.items.length; i++) {
    var path = pinImagePath(before.items[i])
    if (!path || seen[path] === true) continue
    seen[path] = true
    if (!storeImageReferenced(after, path)) paths.push(path)
  }
  return paths
}

// Remove every history copy of a pin. Unrecognized records are kept as they are.
function removePinnedFromHistory(history, pin) {
  var values = Array.isArray(history) ? history : []
  var keys = pinMatchKeys(pin)
  var next = []
  for (var i = 0; i < values.length; i++) {
    var entry = normalizeEntry(values[i])
    if (entry && keysIntersect(entryMatchKeys(entry), keys)) continue
    next.push(values[i])
  }
  return next
}

function prepareSavedItemRow(item, pinned) {
  var normalized = normalizeEntry(item && item.entry)
  if (!normalized) return null
  var row = prepareEntryRow(normalized, -1)
  row.matchKeys = pinMatchKeys(item)
  row.stored = true
  row.itemId = typeof item.id === "string" ? item.id : ""
  row.pinned = pinned === true
  row.name = String(item.name || "")
  if (row.name) row.searchText = row.name.toLowerCase() + " " + row.searchText
  return row
}

function preparePins(pins) {
  var values = Array.isArray(pins) ? pins : []
  var rows = []
  for (var i = 0; i < values.length && i < maxPins; i++) {
    var row = prepareSavedItemRow(values[i], true)
    if (row) rows.push(row)
  }
  return rows
}

function prepareListRows(store, listId) {
  var items = listItems(store, listId)
  if (items.length === 0) return []
  var pinnedSet = Object.create(null)
  var pinned = Array.isArray(store.pinned) ? store.pinned : []
  for (var p = 0; p < pinned.length; p++) {
    if (typeof pinned[p] === "string") pinnedSet[pinned[p]] = true
  }
  var rows = []
  for (var i = 0; i < items.length && i < maxListItems; i++) {
    var item = items[i]
    var row = prepareSavedItemRow(item, pinnedSet[item.id] === true)
    if (row) rows.push(row)
  }
  return rows
}

function listSubtitleLabel(names) {
  if (!names || !names.length) return ""
  return names[0] + (names.length > 1 ? " +" + (names.length - 1) : "")
}

// One pass over the lists builds every item's list names (as itemListNames gives
// them) and one pass over the items indexes them; asking per item or per list
// would cost lists × list length or lists × items.
function prepareListedRows(store) {
  if (!store || !Array.isArray(store.lists)) return []
  var namesById = Object.create(null)
  for (var n = 0; n < store.lists.length; n++) {
    var named = store.lists[n]
    if (!named || !Array.isArray(named.items) || typeof named.name !== "string" || !named.name) continue
    var once = Object.create(null)
    for (var m = 0; m < named.items.length; m++) {
      var memberId = named.items[m]
      if (typeof memberId !== "string" || once[memberId] === true) continue
      once[memberId] = true
      if (!namesById[memberId]) namesById[memberId] = []
      namesById[memberId].push(named.name)
    }
  }
  var byId = Object.create(null)
  var stored = Array.isArray(store.items) ? store.items : []
  for (var j = 0; j < stored.length; j++) {
    if (stored[j] && typeof stored[j].id === "string") byId[stored[j].id] = stored[j]
  }
  var seen = Object.create(null)
  var pinned = store.pinned || []
  for (var p = 0; p < pinned.length; p++) seen[pinned[p]] = true
  var rows = []
  for (var l = 0; l < store.lists.length; l++) {
    var list = store.lists[l]
    var ids = list && Array.isArray(list.items) ? list.items : []
    for (var i = 0; i < ids.length; i++) {
      var item = byId[ids[i]]
      if (!item || seen[item.id]) continue
      seen[item.id] = true
      var row = prepareSavedItemRow(item, false)
      if (row) {
        row.listLabel = listSubtitleLabel(namesById[item.id] || [])
        rows.push(row)
      }
    }
  }
  return rows
}

function listedItemCount(store) {
  if (!store || !Array.isArray(store.lists) || !Array.isArray(store.items)) return 0
  var listed = new Set()
  for (var list of store.lists) {
    if (list && Array.isArray(list.items))
      for (var id of list.items) listed.add(id)
  }
  for (var pinnedId of store.pinned || []) listed.delete(pinnedId)
  var count = 0
  for (var item of store.items) {
    if (item && listed.delete(item.id)) count++
  }
  return count
}

function clearHistoryMessage(pinCount, listItemCount) {
  var pins = Math.max(0, Math.floor(Number(pinCount) || 0))
  var items = Math.max(0, Math.floor(Number(listItemCount) || 0))
  var kept = []
  if (pins) kept.push(pins + (pins === 1 ? " pinned entry" : " pinned entries"))
  if (items) kept.push(items + (items === 1 ? " list item" : " list items"))
  if (!kept.length) return "Delete entire clipboard history?"
  return "Delete clipboard history? " + kept.join(" and ") + (pins + items === 1 ? " is kept." : " are kept.")
}

function footerHints(hasLists, dropLevel) {
  var level = Number(dropLevel) || 0
  var hints = []
  if (level < 4) hints.push("Ctrl+J/K move")
  if (level < 1) hints.push("Ctrl+Space expand")
  if (level < 2) hints.push("Ctrl+E edit")
  if (level < 5) hints.push("Ctrl+1–5 filter")
  hints.push("Ctrl+P pin", "Ctrl+L list")
  if (hasLists) hints.push("Tab lists")
  hints.push("Enter paste", "Shift+Enter copy")
  return hints.join(level >= 3 ? " · " : "  ·  ")
}

function itemListNames(store, itemId) {
  var ids = itemListIds(store, itemId)
  var names = []
  for (var i = 0; i < ids.length; i++) {
    var list = findList(store, ids[i])
    if (list && typeof list.name === "string" && list.name) names.push(list.name)
  }
  return names
}

function membershipChipLabels(names) {
  if (!Array.isArray(names) || names.length === 0) return []
  if (names.length === 1) return [String(names[0])]
  if (names.length === 2) return [String(names[0]), String(names[1])]
  return [String(names[0]), "+" + (names.length - 1)]
}

function deleteListMessage(name, counts) {
  var listName = String(name || "")
  var values = counts && typeof counts === "object" ? counts : {}
  var dropped = Math.max(0, Math.floor(Number(values.dropped) || 0))
  var kept = Math.max(0, Math.floor(Number(values.kept) || 0))
  var prefix = "Delete list " + listName + "? "
  var suffix = " Clipboard history is not affected."
  if (dropped === 0 && kept === 0) return prefix + "It is empty." + suffix
  if (kept === 0) {
    return prefix + (dropped === 1
      ? "Its 1 saved item will be removed."
      : "Its " + dropped + " saved items will be removed.") + suffix
  }
  if (dropped === 0) {
    return prefix + (kept === 1
      ? "Its 1 item is kept because it is also pinned or in another list."
      : "Its " + kept + " items are kept because they are also pinned or in other lists.") + suffix
  }
  var removedPart = dropped === 1
    ? "1 saved item will be removed"
    : dropped + " saved items will be removed"
  var keptPart = kept === 1
    ? "1 that is also pinned or in another list is kept."
    : kept + " that are also pinned or in other lists are kept."
  return prefix + removedPart + "; " + keptPart + suffix
}

function listErrorMessage(status, listName) {
  if (status === "name-empty") return "List names cannot be empty"
  if (status === "name-too-long")
    return "List names can have at most " + maxListNameLength + " characters"
  if (status === "name-reserved")
    return "“" + reservedListName + "” is reserved; choose another list name"
  if (status === "name-taken") return "A list with that name already exists"
  if (status === "lists-full")
    return "List limit reached (" + maxLists + "); delete a list first"
  if (status === "list-full") {
    var target = typeof listName === "string" && listName.length > 0 ? listName : "List"
    return target + " is full (" + maxListItems + " items); remove an item first"
  }
  if (status === "items-full")
    return "Saved item limit reached (" + maxSavedItems + "); remove a saved item first"
  if (status === "oversized") return "Saved items would exceed their size limit"
  return "Could not update lists"
}

function listPickerRows(store, itemId, query, revealListId) {
  var lists = store && typeof store === "object" && Array.isArray(store.lists) ? store.lists : []
  var id = typeof itemId === "string" ? itemId : ""
  var rawQuery = typeof query === "string" ? query : ""
  var candidate = normalizeListName(rawQuery)
  var candidateLower = candidate.toLowerCase()
  var terms = candidateLower ? candidateLower.split(/\s+/) : []
  var rows = []
  var exactMatch = false

  for (var i = 0; i < lists.length; i++) {
    var list = lists[i]
    if (!list || typeof list !== "object" || typeof list.name !== "string") continue
    var name = list.name
    var lower = normalizeListName(name).toLowerCase()
    if (candidateLower && lower === candidateLower) exactMatch = true
    var matched = true
    for (var t = 0; t < terms.length; t++) {
      if (!actionTextMatches(name.toLowerCase(), terms[t])) {
        matched = false
        break
      }
    }
    if (!matched && !(revealListId && list.id === revealListId)) continue
    var items = Array.isArray(list.items) ? list.items : []
    rows.push({
      listId: typeof list.id === "string" ? list.id : "",
      name: name,
      count: items.length,
      checked: id !== "" && items.indexOf(id) >= 0
    })
  }

  return {
    rows: rows,
    createName: candidate && !exactMatch ? candidate : ""
  }
}

function allListsRows(store, query, historyCount, activeId, revealListId) {
  var picker = listPickerRows(store, "", query, revealListId)
  var rows = picker.rows.map(function(row) {
    return { kind: "list", listId: row.listId, label: row.name, count: row.count, checked: row.listId === activeId }
  })
  var candidate = normalizeListName(query)
  var terms = candidate.toLowerCase().split(/\s+/)
  if (terms.every(function(term) { return actionTextMatches("clipboard", term) }))
    rows.unshift({ kind: "list", listId: "", label: "Clipboard", count: historyCount, checked: !activeId })
  if (picker.createName)
    rows.push({ kind: "create", label: "Create “" + picker.createName + "”" })
  else if (!candidate)
    rows.push({ kind: "new", label: "New list…" })
  return rows
}

function actionTextMatches(text, term) {
  var offset = 0
  for (var i = 0; i < term.length; i++) {
    offset = text.indexOf(term.charAt(i), offset)
    if (offset < 0) return false
    offset++
  }
  return true
}

function filterActions(actions, query) {
  var needle = String(query || "").trim().toLowerCase()
  if (!needle) return actions
  var terms = needle.split(/\s+/)
  var matches = []
  for (var i = 0; i < actions.length; i++) {
    var action = actions[i]
    var labels = [action.label.toLowerCase()]
    var aliases = action.aliases || []
    for (var j = 0; j < aliases.length; j++) labels.push(aliases[j].toLowerCase())
    var matched = true
    for (var t = 0; t < terms.length; t++) {
      var found = false
      for (var l = 0; l < labels.length; l++) {
        if (actionTextMatches(labels[l], terms[t])) {
          found = true
          break
        }
      }
      if (!found) {
        matched = false
        break
      }
    }
    if (matched) matches.push(action)
  }
  return matches
}

var allowedTextTransforms = {
  "trim-lines": true,
  "trim-trailing": true,
  "remove-leading-tabs": true,
  "dedent": true,
  "join-lines": true,
  "remove-empty-lines": true,
  "deduplicate-lines": true,
  "sort-ascending": true,
  "sort-descending": true,
  "uppercase": true,
  "lowercase": true
}

function dedentText(text) {
  var parts = text.split(/(\r\n|[\r\n\u2028\u2029])/)
  var prefix = null
  for (var i = 0; i < parts.length; i += 2) {
    var line = parts[i]
    if (!/[^ \t]/.test(line)) continue
    if (prefix === null) {
      prefix = /^[ \t]*/.exec(line)[0]
    } else {
      var length = 0
      while (length < prefix.length && prefix.charAt(length) === line.charAt(length)) length++
      prefix = prefix.slice(0, length)
    }
    if (prefix.length === 0) return text
  }
  if (prefix === null) return text

  for (var j = 0; j < parts.length; j += 2) {
    if (/[^ \t]/.test(parts[j])) parts[j] = parts[j].slice(prefix.length)
  }
  return parts.join("")
}

function transformTextLines(text, actionId) {
  var firstSeparator = /\r\n|[\r\n\u2028\u2029]/.exec(text)
  var separator = firstSeparator ? firstSeparator[0] : "\n"
  var lines = text.split(/\r\n|[\r\n\u2028\u2029]/)
  var terminal = !!firstSeparator && lines[lines.length - 1] === ""
  // A final terminator is not an extra line; earlier empty lines remain data.
  if (terminal) lines.pop()

  var i
  if (actionId === "sort-ascending" || actionId === "sort-descending") {
    var direction = actionId === "sort-ascending" ? 1 : -1
    for (i = 0; i < lines.length; i++) {
      lines[i] = { text: lines[i], key: lines[i].toLowerCase(), index: i }
    }
    lines.sort(function(left, right) {
      if (left.key < right.key) return -direction
      if (left.key > right.key) return direction
      return left.index - right.index
    })
    for (i = 0; i < lines.length; i++) lines[i] = lines[i].text
  } else {
    var joinLines = actionId === "join-lines"
    var removeEmpty = joinLines || actionId === "remove-empty-lines"
    var seen = actionId === "deduplicate-lines" ? Object.create(null) : null
    var kept = 0
    for (i = 0; i < lines.length; i++) {
      var line = lines[i]
      if (joinLines) line = line.replace(/^[ \t]+|[ \t]+$/g, "")
      if (removeEmpty && !/[^ \t]/.test(line)) continue
      if (seen) {
        if (seen[line]) continue
        seen[line] = true
      }
      lines[kept++] = line
    }
    lines.length = kept
  }

  if (actionId === "join-lines") return lines.join(" ")
  return lines.join(separator) + (terminal && lines.length > 0 ? separator : "")
}

function transformText(text, actionId) {
  if (typeof text !== "string" || typeof actionId !== "string" || allowedTextTransforms[actionId] !== true)
    return { status: "invalid" }
  if (text.length > maxEntryTextLength) return { status: "oversized" }

  var result
  if (actionId === "trim-lines") {
    result = text.replace(/^[ \t]+|[ \t]+$/gm, "")
  } else if (actionId === "trim-trailing") {
    result = text.replace(/[ \t]+$/gm, "")
  } else if (actionId === "remove-leading-tabs") {
    result = text.replace(/^\t+/gm, "")
  } else if (actionId === "dedent") {
    result = dedentText(text)
  } else if (actionId === "uppercase") {
    result = text.toUpperCase()
  } else if (actionId === "lowercase") {
    result = text.toLowerCase()
  } else {
    result = transformTextLines(text, actionId)
  }

  if (result.length > maxEntryTextLength) return { status: "oversized" }
  return { status: "ok", text: result }
}

function findTextIndex(history, text) {
  var values = Array.isArray(history) ? history : []
  var target = String(text || "")
  for (var i = 0; i < values.length; i++) {
    var entry = normalizeEntry(values[i])
    if (entry && entry.type === "text" && !entry.oversized && entry.text === target) return i
  }
  return -1
}

function entryText(history, index) {
  var values = Array.isArray(history) ? history : []
  var target = Number(index)
  if (isNaN(target) || target < 0 || target >= values.length) return ""
  var entry = normalizeEntry(values[target])
  return entry && entry.type === "text" && !entry.oversized ? String(entry.text || "") : ""
}

function textPreview(history, index, limit) {
  var text = entryText(history, index)
  var max = Number(limit)
  if (isNaN(max) || max <= 0 || text.length <= max)
    return { text: text, truncated: false, totalLength: text.length }

  return { text: text.slice(0, max), truncated: true, totalLength: text.length }
}

if (typeof module !== "undefined") {
  module.exports = {
    maxHistoryFileBytes: maxHistoryFileBytes,
    maxHistoryEntries: maxHistoryEntries,
    maxEntryTextLength: maxEntryTextLength,
    maxAggregateTextLength: maxAggregateTextLength,
    maxImagePathLength: maxImagePathLength,
    maxCapturedAtLength: maxCapturedAtLength,
    utf8ByteLength: utf8ByteLength,
    detectColor: detectColor,
    colorDetails: colorDetails,
    filterActions: filterActions,
    transformText: transformText,
    parseHistory: parseHistory,
    validateHistory: validateHistory,
    addEntry: addEntry,
    serializeHistory: serializeHistory,
    historiesEqual: historiesEqual,
    historyWriteDisposition: historyWriteDisposition,
    removeEntryAt: removeEntryAt,
    findTextIndex: findTextIndex,
    clearHistory: clearHistory,
    searchableText: searchableText,
    previewText: previewText,
    imagePreviewText: imagePreviewText,
    filePaths: filePaths,
    fileEntryText: fileEntryText,
    fullText: fullText,
    prepareRows: prepareRows,
    displayRows: displayRows,
    matchCount: matchCount,
    displaySections: displaySections,
    sectionCaption: sectionCaption,
    entryKey: entryKey,
    entryMatchKeys: entryMatchKeys,
    maxPins: maxPins,
    maxPinNameLength: maxPinNameLength,
    maxPinsFileBytes: maxPinsFileBytes,
    storeFileVersion: storeFileVersion,
    maxLists: maxLists,
    maxListItems: maxListItems,
    maxSavedItems: maxSavedItems,
    maxListNameLength: maxListNameLength,
    reservedListName: reservedListName,
    normalizePinName: normalizePinName,
    normalizeListName: normalizeListName,
    listNameStatus: listNameStatus,
    pinMatchKeys: pinMatchKeys,
    pinnedKeySet: pinnedKeySet,
    pinKey: pinKey,
    findPinIndex: findPinIndex,
    findPinByKey: findPinByKey,
    validatePins: validatePins,
    parsePins: parsePins,
    emptyStore: emptyStore,
    validateStore: validateStore,
    parseStore: parseStore,
    serializeStore: serializeStore,
    mergeStores: mergeStores,
    isConflictName: isConflictName,
    storeImageNames: storeImageNames,
    rerootImagePaths: rerootImagePaths,
    storePins: storePins,
    findSavedItem: findSavedItem,
    findSavedItemById: findSavedItemById,
    findList: findList,
    pinEntry: pinEntry,
    pinItem: pinItem,
    unpinItem: unpinItem,
    renameItem: renameItem,
    createList: createList,
    renameList: renameList,
    deleteList: deleteList,
    listDeletionCounts: listDeletionCounts,
    addEntryToList: addEntryToList,
    addItemToList: addItemToList,
    removeFromList: removeFromList,
    itemListIds: itemListIds,
    itemListNames: itemListNames,
    listItems: listItems,
    listPickerRows: listPickerRows,
    allListsRows: allListsRows,
    movedListOrder: movedListOrder,
    setListOrder: setListOrder,
    membershipChipLabels: membershipChipLabels,
    deleteListMessage: deleteListMessage,
    listErrorMessage: listErrorMessage,
    pinImagePath: pinImagePath,
    storeImageReferenced: storeImageReferenced,
    releasedImagePaths: releasedImagePaths,
    removePinnedFromHistory: removePinnedFromHistory,
    preparePins: preparePins,
    prepareListRows: prepareListRows,
    prepareListedRows: prepareListedRows,
    listedItemCount: listedItemCount,
    listSubtitleLabel: listSubtitleLabel,
    footerHints: footerHints,
    clearHistoryMessage: clearHistoryMessage,
    tabCountLabel: tabCountLabel,
    entryCountLabel: entryCountLabel,
    listEmptyText: listEmptyText,
    previewCaption: previewCaption,
    entryText: entryText,
    textPreview: textPreview,
    markdownLink: markdownLink,
    faviconHostName: faviconHostName,
    faviconHost: faviconHost,
    faviconDirectory: faviconDirectory,
    validFaviconFile: validFaviconFile,
    faviconResult: faviconResult,
    relativeLuminance: relativeLuminance,
    over: over,
    contrastRatio: contrastRatio,
    faviconBaseBackground: faviconBaseBackground,
    faviconSurface: faviconSurface,
    faviconPlate: faviconPlate
  }
}
