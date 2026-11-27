#!/usr/bin/env node

const assert = require("node:assert/strict");
const history = require("../ClipboardHistory.js");
const icons = require("../Icons.js");

// Clipboard.qml's HugeIcon renders these trusted paths as inline SVG on the shared
// 24-unit grid, so path data must stay plain SVG path commands (no quotes or markup).
assert.equal(icons.viewBox, 24);
assert.equal(icons.strokeWidth, 1.5);
for (const name of ["search", "pin", "text", "link", "image", "color", "folder", "clipboard"]) {
  const paths = icons.paths[name];
  assert.ok(Array.isArray(paths) && paths.length >= 1 && paths.length <= 4, name);
  for (const path of paths) assert.match(path, /^M[-0-9. ,A-Za-z]+$/, name);
}

function parsedEntries(values) {
  const result = history.parseHistory(JSON.stringify(values));
  assert.equal(result.status, "ok");
  return result.entries;
}

const actions = [
  { id: "open", label: "Open in browser", aliases: ["launch URL"] },
  { id: "copy", label: "Copy", aliases: ["duplicate"] },
  { id: "remove", label: "Remove entry", aliases: ["delete"] },
];
assert.deepEqual(history.filterActions(actions, " \t ").map((a) => a.id), ["open", "copy", "remove"]);
assert.deepEqual(history.filterActions(actions, "BRW url").map((a) => a.id), ["open"]);
assert.deepEqual(history.filterActions(actions, "dplt").map((a) => a.id), ["copy"]);
// Every term must match the same action, and a term cannot span label/alias boundaries.
assert.deepEqual(history.filterActions(actions, "open delete"), []);
assert.deepEqual(history.filterActions(actions, "ydup"), []);
assert.deepEqual(history.filterActions(actions.slice(1), "browser"), []);

// ASCII-only cleanup must leave mixed separators, non-ASCII spaces, and internal tabs intact.
const spacedLines = "  alpha \t\r\n\tbeta  \r \tγ\t\u2028  \u00a0delta\u00a0 \t\u2029\t\té\tmiddle \n\t ";
for (const [action, expected] of [
  ["trim-lines", "alpha\r\nbeta\rγ\u2028\u00a0delta\u00a0\u2029é\tmiddle\n"],
  ["trim-trailing", "  alpha\r\n\tbeta\r \tγ\u2028  \u00a0delta\u00a0\u2029\t\té\tmiddle\n"],
  ["remove-leading-tabs", "  alpha \t\r\nbeta  \r \tγ\t\u2028  \u00a0delta\u00a0 \t\u2029é\tmiddle \n "],
]) {
  assert.deepEqual(history.transformText(spacedLines, action), { status: "ok", text: expected }, action);
}

// Dedent compares literal prefixes, ignores ASCII-blank lines, and preserves their contents.
for (const [input, expected] of [
  [" \talpha\r\n \t  beta\n\t \r \t\tgamma\u2028 \t\u00a0\u2029 \tdelta\n",
    "alpha\r\n  beta\n\t \r\tgamma\u2028\u00a0\u2029delta\n"],
  [" \talpha\n  beta", "\talpha\n beta"],
  ["  alpha\n\tbeta", "  alpha\n\tbeta"],
  ["  alpha\n \u00a0\n", " alpha\n\u00a0\n"],
  ["\t \r\n \t\u2028\n", "\t \r\n \t\u2028\n"],
]) {
  assert.deepEqual(history.transformText(input, "dedent"), { status: "ok", text: expected });
}

assert.deepEqual(
  history.transformText(" alpha \r\n \t\n\tbeta \rca\tfe\u2028 \u00a0 \u2029last  \n", "join-lines"),
  { status: "ok", text: "alpha beta ca\tfe \u00a0 last" },
);
assert.deepEqual(
  history.transformText(" \t\r\nbeta\n\r\u00a0\u2028 \u2029alpha\r", "remove-empty-lines"),
  { status: "ok", text: "beta\r\n\u00a0\r\nalpha\r\n" },
);
// Deduplication keeps exact whitespace/case, the first empty line, and ordinary object-key names.
assert.deepEqual(
  history.transformText("beta\r\nAlpha\nbeta\ralpha\u2028 beta\u2029__proto__\nconstructor\n__proto__\n\n\nlast\r\n",
    "deduplicate-lines"),
  { status: "ok", text: "beta\r\nAlpha\r\nalpha\r\n beta\r\n__proto__\r\nconstructor\r\n\r\nlast\r\n" },
);

const sortableLines = "beta\nAlpha\nalpha\n10\n2\nAlpha\n";
for (const [action, expected] of [
  ["sort-ascending", "10\n2\nAlpha\nalpha\nAlpha\nbeta\n"],
  ["sort-descending", "beta\nAlpha\nalpha\nAlpha\n2\n10\n"],
]) {
  assert.deepEqual(history.transformText(sortableLines, action), { status: "ok", text: expected });
}
// Interior blanks and whitespace participate in ordering, but a final terminator does not.
for (const [action, expected] of [
  ["sort-ascending", "\r\n a\r\na\r\na \r\nb\r\n"],
  ["sort-descending", "b\r\na \r\na\r\n a\r\n\r\n"],
]) {
  assert.deepEqual(history.transformText("b\r\n\r\na \n a\u2028a\u2029", action),
    { status: "ok", text: expected });
}
assert.deepEqual(
  history.transformText("Z\nä\nÅ\nA\u030a\nİ\ni\u0307\n", "sort-ascending"),
  { status: "ok", text: "A\u030a\nİ\ni\u0307\nZ\nä\nÅ\n" },
);
assert.deepEqual(history.transformText("b\u2028a\u2029", "sort-ascending"),
  { status: "ok", text: "a\u2028b\u2028" });
assert.deepEqual(history.transformText("b\na", "sort-ascending"), { status: "ok", text: "a\nb" });
assert.deepEqual(history.transformText("\n", "sort-ascending"), { status: "ok", text: "\n" });
assert.deepEqual(history.transformText("\n\n", "deduplicate-lines"), { status: "ok", text: "\n" });

// Case conversion is Unicode-aware and contextual, without trimming or normalization.
assert.deepEqual(
  history.transformText(" \tstraße ﬁ e\u0301 𐐨\r\nİ\u2028", "uppercase"),
  { status: "ok", text: " \tSTRASSE FI E\u0301 𐐀\r\nİ\u2028" },
);
assert.deepEqual(
  history.transformText(" \tΟΣ İ ẞ E\u0301 𐐀\r\n", "lowercase"),
  { status: "ok", text: " \tος i\u0307 ß e\u0301 𐐨\r\n" },
);
// Empty drafts are previewable, even when every source line was removed.
assert.deepEqual(history.transformText("", "trim-lines"), { status: "ok", text: "" });
assert.deepEqual(history.transformText(" \t\r\n\t\u2028", "remove-empty-lines"), { status: "ok", text: "" });
assert.deepEqual(history.transformText(" \t\r\n\t\u2028", "join-lines"), { status: "ok", text: "" });

const transformationBody = "m".repeat(9000);
const transformationEntries = parsedEntries(["  zeta\r\n  " + transformationBody + "\r\n  Alpha \t\r\n"]);
const trimmedDraft = history.transformText(history.entryText(transformationEntries, 0), "trim-lines");
assert.deepEqual(trimmedDraft, { status: "ok", text: "zeta\r\n" + transformationBody + "\r\nAlpha\r\n" });
assert.deepEqual(
  history.transformText(trimmedDraft.text, "sort-ascending"),
  { status: "ok", text: "Alpha\r\n" + transformationBody + "\r\nzeta\r\n" },
);

assert.deepEqual(history.transformText({ text: "alpha" }, "uppercase"), { status: "invalid" });
assert.deepEqual(history.transformText("alpha", "toString"), { status: "invalid" });
assert.deepEqual(history.transformText("alpha", { toString: () => "uppercase" }), { status: "invalid" });
// Both limits count UTF-16 code units, not UTF-8 bytes; oversized inputs cannot be shrunk into acceptance.
assert.deepEqual(
  history.transformText("é".repeat(history.maxEntryTextLength), "uppercase"),
  { status: "ok", text: "É".repeat(history.maxEntryTextLength) },
);
const oversizedDraft = " ".repeat(history.maxEntryTextLength + 1);
assert.deepEqual(history.transformText(oversizedDraft, "trim-lines"), { status: "oversized" });
assert.deepEqual(history.transformText(oversizedDraft, "unknown"), { status: "invalid" });
const expandingDraft = "ß".repeat(history.maxEntryTextLength / 2);
assert.deepEqual(history.transformText(expandingDraft, "uppercase"),
  { status: "ok", text: "SS".repeat(history.maxEntryTextLength / 2) });
assert.deepEqual(history.transformText(expandingDraft + "ß", "uppercase"), { status: "oversized" });
// Normalizing LF to the first CRLF can also expand an otherwise accepted full-size input.
assert.deepEqual(
  history.transformText("a\r\n" + "b".repeat(history.maxEntryTextLength - 5) + "\nc", "remove-empty-lines"),
  { status: "oversized" },
);

assert.equal(history.utf8ByteLength("plain"), 5);
assert.equal(history.utf8ByteLength("é"), 2);
assert.equal(history.utf8ByteLength("😀"), 4);
assert.equal(history.utf8ByteLength("\ud800"), 3);

assert.equal(history.detectColor("#a954f4"), "#A954F4");
assert.equal(history.detectColor(" 3bd671 "), "#3BD671");
assert.equal(history.detectColor("color #a954f4"), "");
assert.equal(history.detectColor("#abcd"), "#AABBCCDD");
assert.equal(history.detectColor("#abc"), "#AABBCC");
assert.equal(history.detectColor("#123f"), "#112233");
assert.deepEqual(history.colorDetails(" \t7aa2f780\n"), history.colorDetails("#7aa2f780"));
assert.equal(history.detectColor("12345678"), "#12345678");

// Each expression exercises a distinct CSS syntax or conversion boundary.
for (const [expression, expected] of [
  ["RGB(122, 162, 247)", "#7AA2F7"],
  ["rgba(100%, 0%, 0%, 50%)", "#FF000080"],
  ["rgb(100% 0 0 / .5)", "#FF000080"],
  ["rgba(255 0 0)", "#FF0000"],
  ["rgb(1e2 0 0)", "#640000"],
  ["hsl(120, 100%, 50%)", "#00FF00"],
  ["hsla(.5turn 100% 50% / 25%)", "#00FFFF40"],
  ["hsl(-100grad 100% 50%)", "#8000FF"],
  [`hsl(${Math.PI}rad 100% 50%)`, "#00FFFF"],
  ["hsl(720deg 100% 50%)", "#FF0000"],
  ["hsl(1e308deg 0% 100%)", "#FFFFFF"],
  ["rgba(255, 0, 0, 0)", "#FF000000"],
]) {
  assert.equal(history.detectColor(expression), expected, expression);
}

const alphaLast = history.colorDetails("#10203080");
assert.deepEqual(
  [alphaLast.red, alphaLast.green, alphaLast.blue, alphaLast.alpha],
  [16 / 255, 32 / 255, 48 / 255, 128 / 255],
);
assert.equal(history.colorDetails("rgba(255 0 0 / .5)").alpha, 0.5);

// Converted display expressions must still describe the same color, including
// near-black/near-white values where naive HSL division loses precision.
for (const expression of [
  "#7aa2f780",
  "rgba(12.5, 27.25, 200.5, .125)",
  "hsl(0 100% 1%)",
  "rgb(255 254.99999999999997 255)",
  "#000",
  "#fff",
  "rgba(0, 0, 0, 0)",
]) {
  const details = history.colorDetails(expression);
  for (const rendered of [details.rgb, details.hsl]) {
    const converted = history.colorDetails(rendered);
    assert.ok(converted, `invalid color preview: ${rendered}`);
    for (const channel of ["red", "green", "blue", "alpha"]) {
      assert.ok(
        Math.abs(converted[channel] - details[channel]) < 1 / 255,
        `${expression} changed ${channel} in ${rendered}`,
      );
    }
  }
}

for (const invalid of [
  "#12", "#12345", "#1234567", "abc", "abcd", "1234567", "123456789",
  "color: #abc", "use rgb(1,2,3) here",
  "rgb(256,0,0)", "rgb(-1 0 0)", "rgb(101% 0% 0%)",
  "rgba(0,0,0,2)", "rgb(0 0 0 / -1%)", "rgb(0 0 0 / 101%)",
  "rgb(1, 2 3)", "rgb(1,2,3 / .5)", "rgb(1,2,3,)", "rgb(1 2 3 /)",
  "rgb(1 2 3 / .5 / .5)", "rgb(1, 2%, 3)",
  "hsl(0 1 50%)", "hsl(0 101% 50%)", "hsl(0 50% -1%)",
  "hsl(10% 50% 50%)", "rgb(NaN 0 0)", "rgb(1e309 0 0)",
  "hsl(1e309deg 50% 50%)", "rgb(0x10 0 0)",
]) {
  assert.equal(history.detectColor(invalid), "", invalid);
  assert.equal(history.colorDetails(invalid), null, invalid);
}

const colorExpression = " \tRgBa(100%, 0%, 0%, 50%)\n";
const colorHistory = parsedEntries([
  "ordinary text",
  colorExpression,
  { type: "text", text: "not a color", color: "#FF0000" },
]);
const preparedColors = history.prepareRows(colorHistory);
const colorRows = history.displayRows(preparedColors, "", 50, "colors");
assert.deepEqual(colorRows.map((row) => row.index), [1]);
assert.equal(colorRows[0].colorDetails.alpha, 0.5);
assert.equal(history.entryText(colorHistory, colorRows[0].index), colorExpression);
const savedColors = JSON.parse(history.serializeHistory(colorHistory).text);
assert.deepEqual(savedColors[1], { type: "text", text: colorExpression });
assert.deepEqual(
  history.displayRows(history.prepareRows(history.parseHistory(JSON.stringify(savedColors)).entries), "", 50, "colors")
    .map((row) => row.index),
  [1],
);

const entries = parsedEntries([
  { type: "text", text: "#a954f4" },
  { type: "text", text: "ordinary text" },
  { type: "image", path: "/tmp/example.png", mime: "image/png" },
  { type: "text", text: "file:///tmp/file.txt" },
]);
const preparedEntries = history.prepareRows(entries);

assert.deepEqual(
  history.displayRows(preparedEntries, "", 50, "colors").map((row) => row.entryType),
  ["color"],
);
assert.equal(history.displayRows(preparedEntries, "", 50, "colors")[0].index, 0);
assert.deepEqual(
  history.displayRows(preparedEntries, "", 50, "images").map((row) => row.entryType),
  ["image"],
);
assert.equal(history.displayRows(preparedEntries, "", 50, "images")[0].index, 2);
assert.deepEqual(
  history.displayRows(preparedEntries, "ordinary", 50, "all").map((row) => row.previewText),
  ["ordinary text"],
);
assert.equal(history.displayRows(preparedEntries, "ordinary", 50, "all")[0].index, 1);
assert.deepEqual(
  history.displayRows(preparedEntries, "", 50, "text").map((row) => row.index),
  [1, 3],
);

// Match counts share the display predicate but ignore the display limit.
for (const [query, filter] of [["", "all"], ["", "colors"], ["", "images"], ["", "text"], ["ordinary", "all"],
  ["  ORDINARY ", "text"], ["missing", "all"], ["", "bogus"]]) {
  assert.equal(
    history.matchCount(preparedEntries, query, filter),
    history.displayRows(preparedEntries, query, 1000, filter).length,
    `${query}/${filter}`,
  );
}
assert.equal(history.matchCount(preparedEntries, "", "all"), 4);
assert.equal(history.matchCount(preparedEntries, "", "text"), 2);
assert.equal(history.matchCount(null, "", "all"), 0);
const manyPrepared = history.prepareRows(parsedEntries(
  Array.from({ length: 85 }, (_, i) => ({ type: "text", text: `entry ${i}` })),
));
assert.equal(history.displayRows(manyPrepared, "", 60, "all").length, 60);
assert.equal(history.matchCount(manyPrepared, "", "all"), 85);
assert.equal(history.matchCount(manyPrepared, "entry 1", "all"), 11);
assert.equal(history.matchCount(manyPrepared, "", "links"), 0);

assert.equal(history.entryCountLabel(7, 7), "7 ENTRIES");
assert.equal(history.entryCountLabel(60, 85), "60 OF 85 ENTRIES");
assert.equal(history.entryCountLabel(1, 1), "1 ENTRY");
assert.equal(history.entryCountLabel(0, 0), "0 ENTRIES");
assert.equal(history.entryCountLabel(90, 85), "85 ENTRIES");
assert.equal(history.previewCaption("image", 1, 7), "IMAGE · 1 OF 7");
assert.equal(history.previewCaption("oversized", 3, 85), "TEXT · 3 OF 85");
assert.equal(history.previewCaption("link", 2, 2), "LINK · 2 OF 2");
assert.equal(history.previewCaption("unknown", 1, 1), "TEXT · 1 OF 1");
assert.equal(history.previewCaption("constructor", 1, 1), "TEXT · 1 OF 1");

const originalLink = " \thttps://EXAMPLE.com/Docs?q=clipboard#section\n";
const linkEntries = parsedEntries([
  { type: "text", text: "ordinary text" },
  { type: "text", text: originalLink },
  { type: "text", text: "example.org/manual" },
  { type: "text", text: "http://localhost:3000/settings" },
  { type: "text", text: "http://[::1]:8080/" },
  { type: "text", text: "https://display-name@example.net:443/path" },
  { type: "text", text: "https://例え.テスト/資料" },
  { type: "text", text: "https://example.com/remote.png" },
  { type: "text", text: "#abc" },
  { type: "text", text: "file:///tmp/local.png" },
  { type: "text", text: "not a link", linkDomain: "forged.test" },
]);
const preparedLinks = history.prepareRows(linkEntries);
const filteredLinks = history.displayRows(preparedLinks, "", 50, "links");
assert.deepEqual(filteredLinks.map((row) => row.index), [1, 2, 3, 4, 5, 6, 7]);
assert.deepEqual(
  filteredLinks.map((row) => row.linkDomain),
  ["example.com", "example.org", "localhost", "[::1]", "example.net", "例え.テスト", "example.com"],
);
assert.deepEqual(history.displayRows(preparedLinks, "docs", 50, "links").map((row) => row.index), [1]);
assert.deepEqual(history.displayRows(preparedLinks, "", 50, "text").map((row) => row.index), [0, 10]);
assert.deepEqual(history.displayRows(preparedLinks, "", 50, "images").map((row) => row.index), [9]);
assert.equal(preparedLinks[7].previewImage, "");
assert.equal(history.entryText(linkEntries, filteredLinks[0].index), originalLink);
assert.deepEqual(JSON.parse(history.serializeHistory(linkEntries).text)[1], { type: "text", text: originalLink });

const rejectedLinks = [
  "see https://example.com", "https://example.com\nhttps://example.org",
  '<a href="https://example.com">link</a>', "https://", "https://?query",
  "https://:443/", "https://[invalid]/", "https://example.com\\@other.test/",
  "https://example.com/\u0000", "javascript:alert(1)", "mailto:hello@example.com",
  "https://example.com/" + "a".repeat(8192) + "\ntrailing prose",
];
const rejectedLinkRows = history.prepareRows(parsedEntries(rejectedLinks));
assert.deepEqual(history.displayRows(rejectedLinkRows, "", 50, "links"), []);
assert.ok(rejectedLinkRows.every((row) => row.entryType === "text"));
const boundedLink = "https://example.com/".padEnd(8192, "a");
const boundedLinkRows = history.prepareRows(parsedEntries([boundedLink, boundedLink + "a"]));
assert.deepEqual(history.displayRows(boundedLinkRows, "", 50, "links").map((row) => row.index), [0]);

const unicodeLines = " alpha\tbeta\r\nγ\u00a0δ\r猫\u2028🙂\u2029last\n";
const beyondPreview = "first\n" + "word ".repeat(3000) + "\nlast";
const metadataEntries = parsedEntries([
  { type: "text", text: unicodeLines, wordCount: 99, lineCount: 99 },
  { type: "text", text: beyondPreview },
  { type: "text", text: "x".repeat(20000) },
  { type: "text", text: " \t7aa2f780\n" },
]);
const metadataRows = history.prepareRows(metadataEntries);
assert.deepEqual(
  metadataRows.map((row) => [row.wordCount, row.lineCount]),
  [[7, 6], [3002, 3], [1, 1], [1, 2]],
);
assert.equal(history.displayRows(metadataRows, "first", 50, "text")[0].wordCount, 3002);
assert.deepEqual(history.displayRows(metadataRows.slice(1, 2), "last", 50, "all"), []);
assert.equal(history.entryText(metadataEntries, 1), beyondPreview);
const hashlessRow = history.displayRows(metadataRows, "", 50, "colors")[0];
assert.equal(hashlessRow.index, 3);
assert.equal(hashlessRow.colorDetails.alpha, 128 / 255);
assert.equal(history.entryText(metadataEntries, hashlessRow.index), " \t7aa2f780\n");

const manyFiles = Array.from(
  { length: 400 },
  (_, index) => `file:///tmp/${index === 399 ? "other" : "shared"}/document-${index}.txt`,
).join("\n");
const fileMetadataRows = history.prepareRows(parsedEntries([
  { type: "text", text: manyFiles },
  { type: "text", text: "file:///tmp/Folder%20Name/first.txt\nfile:///tmp/Folder%20Name/second.txt" },
  { type: "text", text: "file:///root-file.txt" },
  { type: "text", text: "file:///tmp/copied-image.png" },
]));
assert.deepEqual(
  fileMetadataRows.map((row) => [row.fileCount, row.directory]),
  [[400, ""], [2, "/tmp/Folder Name"], [1, "/"], [1, "/tmp"]],
);
assert.deepEqual(
  history.displayRows(fileMetadataRows, "", 50, "images").map((row) => row.index),
  [3],
);
const lateFileUri = history.prepareRows(parsedEntries([
  { type: "text", text: "x".repeat(8192) + "\nfile:///tmp/later.png" },
]))[0];
assert.equal(lateFileUri.entryType, "text");
assert.equal(lateFileUri.previewImage, "");

assert.equal(history.findTextIndex(entries, "#a954f4"), 0);
assert.equal(history.findTextIndex(entries, "ordinary text"), 1);
assert.equal(history.findTextIndex(entries, "missing"), -1);

const externallyShifted = history.addEntry(
  entries,
  { type: "text", text: "new capture" },
  50,
);
assert.equal(externallyShifted.status, "ok");
assert.equal(history.findTextIndex(externallyShifted.entries, "ordinary text"), 2);

const promoted = history.addEntry(
  externallyShifted.entries,
  { type: "text", text: "ordinary text" },
  50,
);
assert.equal(promoted.status, "ok");
assert.equal(history.findTextIndex(promoted.entries, "ordinary text"), 0);
assert.notEqual(
  history.serializeHistory(promoted.entries, 50, 1).text,
  history.serializeHistory(externallyShifted.entries, 50, 1).text,
);

const invalidAdded = history.addEntry(entries, { type: "text", text: " \n\t" }, 50);
assert.equal(invalidAdded.status, "invalid");
assert.deepEqual(invalidAdded.entries, entries);

const longText = "x".repeat(140000);
const longEntries = parsedEntries([{ type: "text", text: longText }]);
const preview = history.textPreview(longEntries, 0, 65536);
assert.equal(preview.text.length, 65536);
assert.equal(preview.totalLength, 140000);
assert.equal(preview.truncated, true);
assert.equal(history.entryText(longEntries, 0).length, 140000);

const removed = history.removeEntryAt(entries, 1);
assert.deepEqual(
  removed.map((entry) => entry.type === "text" ? entry.text : entry.path),
  ["#a954f4", "/tmp/example.png", "file:///tmp/file.txt"],
);
assert.deepEqual(history.removeEntryAt(entries, 99), entries);

const serialized = history.serializeHistory(entries, 50, 1);
assert.equal(serialized.status, "ok");
const stored = JSON.parse(serialized.text);
assert.deepEqual(stored[0], { type: "text", text: "#a954f4" });
assert.deepEqual(stored[2], {
  type: "image",
  path: "/tmp/example.png",
  mime: "image/png",
});
assert.equal(
  history.historiesEqual(entries, history.parseHistory(serialized.text).entries),
  true,
);
assert.equal(history.historiesEqual(entries, removed), false);
const matchingWrite = history.parseHistory(serialized.text);
assert.equal(
  history.historyWriteDisposition(matchingWrite, entries, false, false),
  "pending",
);
assert.equal(
  history.historyWriteDisposition(matchingWrite, entries, true, false),
  "confirmed",
);
assert.equal(
  history.historyWriteDisposition(matchingWrite, removed, true, false),
  "failed",
);
assert.equal(
  history.historyWriteDisposition(matchingWrite, entries, false, true),
  "failed",
);

const edited = history.addEntry(
  entries,
  { type: "text", text: "--copy-only" },
  50,
);
assert.equal(edited.status, "ok");
assert.equal(edited.entries[0].text, "--copy-only");
assert.equal(edited.entries.length, entries.length + 1);
assert.equal(
  history.addEntry(edited.entries, { type: "text", text: "--copy-only" }, 50).entries.length,
  edited.entries.length,
);

const editedLarge = history.addEntry(
  entries,
  { type: "text", text: longText + "X" },
  50,
);
assert.equal(editedLarge.status, "ok");
const storedLarge = history.serializeHistory(editedLarge.entries, 50, 1);
assert.equal(storedLarge.status, "ok");
assert.equal(JSON.parse(storedLarge.text)[0].text.length, 140001);
assert.equal(history.parseHistory(storedLarge.text).entries[0].text, longText + "X");

const oneNewline = history.serializeHistory(entries, 50, 1);
const twoNewlines = history.serializeHistory(entries, 50, 2);
assert.equal(oneNewline.text.endsWith("\n\n"), false);
assert.equal(twoNewlines.text.endsWith("\n\n"), true);
assert.notEqual(oneNewline.text, twoNewlines.text);
assert.deepEqual(JSON.parse(oneNewline.text), JSON.parse(twoNewlines.text));

const exactRawLimit = " ".repeat(history.maxHistoryFileBytes);
assert.equal(history.parseHistory(exactRawLimit).status, "invalid");
assert.equal(history.parseHistory(exactRawLimit + " ").status, "oversized");
assert.equal(
  history.parseHistory("é".repeat(history.maxHistoryFileBytes / 2 + 1)).status,
  "oversized",
);

const exactEntryText = "e".repeat(history.maxEntryTextLength);
assert.equal(
  history.parseHistory(JSON.stringify([{ type: "text", text: exactEntryText }])).status,
  "ok",
);
const overLimitText = "e".repeat(history.maxEntryTextLength + 1);
const oversizedStock = history.parseHistory(JSON.stringify([
  { type: "text", text: "before oversized" },
  { type: "text", text: overLimitText },
  { type: "text", text: "after oversized" },
]));
assert.equal(oversizedStock.status, "ok");
assert.equal(oversizedStock.containsOversized, true);
assert.equal(oversizedStock.entries.length, 3);
assert.deepEqual(oversizedStock.entries[1], {
  type: "text",
  text: "",
  oversized: true,
  originalLength: history.maxEntryTextLength + 1,
});
const preparedOversized = history.prepareRows(oversizedStock.entries);
assert.equal(preparedOversized[1].wordCount, null);
assert.equal(preparedOversized[1].lineCount, null);
assert.deepEqual(
  history.displayRows(preparedOversized, "", 50, "all").map((row) => row.entryType),
  ["text", "oversized", "text"],
);
assert.equal(
  history.displayRows(preparedOversized, "after", 50, "all")[0].index,
  2,
);
assert.equal(history.displayRows(preparedOversized, "1048577", 50, "all").length, 0);
assert.equal(history.entryText(oversizedStock.entries, 1), "");
assert.equal(history.serializeHistory(oversizedStock.entries, 50, 1).status, "oversized");
assert.equal(history.serializeHistory(oversizedStock.entries, 50, 1).containsOversized, true);
assert.equal(history.validateHistory(oversizedStock.entries).status, "ok");
assert.equal(
  history.parseHistory(JSON.stringify([{
    type: "text",
    text: "x",
    oversized: true,
    originalLength: history.maxEntryTextLength + 1,
  }])).status,
  "invalid",
);

const addWithOversized = history.addEntry(
  oversizedStock.entries,
  { type: "text", text: "must not discard history" },
  50,
);
assert.equal(addWithOversized.status, "oversized");
assert.equal(addWithOversized.containsOversized, true);
assert.deepEqual(addWithOversized.entries, oversizedStock.entries);

const withoutOversized = history.removeEntryAt(oversizedStock.entries, 1);
assert.equal(history.serializeHistory(withoutOversized, 50, 1).status, "ok");
assert.deepEqual(
  JSON.parse(history.serializeHistory(withoutOversized, 50, 1).text)
    .map((entry) => entry.text),
  ["before oversized", "after oversized"],
);

const twoOversized = history.parseHistory(JSON.stringify([
  { type: "text", text: overLimitText },
  { type: "text", text: overLimitText },
]));
assert.equal(twoOversized.status, "ok");
assert.equal(twoOversized.entries.length, 2);
assert.equal(
  history.serializeHistory(history.removeEntryAt(twoOversized.entries, 0), 50, 1).status,
  "oversized",
);

assert.equal(
  history.addEntry([], "e".repeat(history.maxEntryTextLength + 1), 50).status,
  "oversized",
);

const counted = history.parseHistory(JSON.stringify(
  Array.from(
    { length: history.maxHistoryEntries + 1 },
    (_, index) => ({ type: "text", text: `entry-${index}` }),
  ),
));
assert.equal(counted.status, "ok");
assert.equal(counted.truncated, true);
assert.equal(counted.entries.length, history.maxHistoryEntries);
assert.equal(
  history.displayRows(history.prepareRows(counted.entries), "entry-299", 50, "all")[0].index,
  299,
);

const invalidMiddle = history.parseHistory(JSON.stringify([
  { type: "text", text: "first" },
  null,
  { type: "text", text: "third" },
]));
assert.equal(invalidMiddle.status, "invalid");
assert.deepEqual(invalidMiddle.entries, []);

assert.equal(
  history.parseHistory(JSON.stringify([
    { type: "image", path: "relative.png", mime: "image/png" },
  ])).status,
  "invalid",
);
assert.equal(
  history.parseHistory(JSON.stringify([
    { type: "image", path: "/tmp/example.png", mime: "text/html" },
  ])).status,
  "invalid",
);
assert.equal(
  history.parseHistory(JSON.stringify([
    {
      type: "image",
      path: "/" + "p".repeat(history.maxImagePathLength),
      mime: "image/png",
    },
  ])).status,
  "invalid",
);
assert.equal(
  history.parseHistory(JSON.stringify([
    {
      type: "image",
      path: "/tmp/example.png",
      mime: "image/png",
      capturedAt: "t".repeat(history.maxCapturedAtLength + 1),
    },
  ])).status,
  "invalid",
);

const maximumChunks = Array.from(
  { length: 4 },
  (_, index) => ({
    type: "text",
    text: "q".repeat(history.maxEntryTextLength - 1) + String(index),
  }),
);
assert.equal(history.validateHistory(maximumChunks).status, "ok");
assert.equal(
  history.validateHistory(maximumChunks.concat(maximumChunks[0])).status,
  "oversized",
);
assert.equal(history.serializeHistory(maximumChunks, 300, 1).status, "oversized");

const aggregateRejected = history.addEntry(
  maximumChunks,
  { type: "text", text: "new" },
  300,
);
assert.equal(aggregateRejected.status, "oversized");
assert.equal(aggregateRejected.truncated, false);
assert.deepEqual(
  aggregateRejected.entries.map((entry) => entry.text),
  maximumChunks.map((entry) => entry.text),
);

const countTrimmed = history.addEntry(
  counted.entries,
  { type: "text", text: "newest" },
  history.maxHistoryEntries,
);
assert.equal(countTrimmed.status, "ok");
assert.equal(countTrimmed.truncated, true);
assert.equal(countTrimmed.entries.length, history.maxHistoryEntries);
assert.equal(countTrimmed.entries[0].text, "newest");

console.log("clipboard history model: ok");
