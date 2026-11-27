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

// Favicons: only explicit http(s) URLs to an eligible DNS name on the default port
// or :443/:80. Bare domains, IP literals, user information, single labels, and
// special-use suffixes never queue a request.
assert.deepEqual(preparedLinks.map((row) => row.faviconHost),
  ["", "example.com", "", "", "", "", "", "example.com", "", "", ""]);
for (const [text, host] of [
  ["https://GitHub.com/idr4n/repo?tab=readme#top", "github.com"],
  ["http://news.ycombinator.com/item?id=1", "news.ycombinator.com"],
  ["https://docs.python.org:443/3/", "docs.python.org"],
  ["http://example.org:80", "example.org"],
  ["https://www.example.co.uk./path", "www.example.co.uk"],
  ["https://xn--bcher-kva.xn--tckwe/", "xn--bcher-kva.xn--tckwe"],
  ["https://a-b.c-d.dev", "a-b.c-d.dev"],
]) assert.equal(history.faviconHost(text), host, text);
for (const text of [
  "example.com", "example.com/docs", "README.md", "module.py", "os.path",
  "https://example.com:8443/", "https://example.com:0443/", "https://example.com:/",
  "https://user@example.com/", "https://user:secret@example.com/",
  "https://127.0.0.1/", "http://192.168.1.1/admin", "https://[2606:4700::1]/", "https://0x7f.1/",
  "https://1.2.3.4./", "https://localhost/", "http://localhost:3000/", "https://intranet/",
  "https://app.localhost/", "https://printer.local/", "https://nas.lan/", "https://router.home/",
  "https://db.internal/", "https://box.localdomain/", "https://srv.corp/", "https://srv.intranet/",
  "https://x.private/", "https://nas.home.arpa/", "https://1.0.0.127.in-addr.arpa/",
  "https://hidden.onion/", "https://site.test/", "https://site.example/", "https://site.invalid/",
  "https://例え.テスト/", "https://bücher.de/", "https://Kelvin.com/", "https://-bad.com/",
  "https://bad-.com/", "https://a..com/", "https://.com/", "https://example.c/", "https://example.123/",
  "https://" + "a".repeat(64) + ".com/", "https://" + ("a".repeat(60) + ".").repeat(5) + "com/",
  "ftp://example.com/", "https://example.com/ path", "see https://example.com",
]) assert.equal(history.faviconHost(text), "", text);
assert.equal(history.faviconHostName("Example.COM."), "example.com");
assert.equal(history.faviconHostName("example.com.."), "");
assert.equal(history.faviconHostName(null), "");
assert.equal(history.faviconHostName("a".repeat(63) + "." + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(57) + ".com"),
  "a".repeat(63) + "." + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(57) + ".com");
assert.equal(history.faviconHostName("a".repeat(63) + "." + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(58) + ".com"), "");

assert.equal(history.faviconDirectory("/home/me/.cache", "/home/me"), "/home/me/.cache/clipboard-plus/favicons");
assert.equal(history.faviconDirectory("/var/cache/me//", "/home/me"), "/var/cache/me/clipboard-plus/favicons");
assert.equal(history.faviconDirectory("", "/home/me/"), "/home/me/.cache/clipboard-plus/favicons");
assert.equal(history.faviconDirectory("relative/cache", "/home/me"), "/home/me/.cache/clipboard-plus/favicons");
for (const [cache, home] of [["", ""], ["", "relative"], ["/", "/home/me"], ["/a//b", "/home/me"],
  ["/a/./b", "/home/me"], ["/a/../b", "/home/me"], ["/a/..", "/home/me"], ["/a\nb", "/home/me"]])
  assert.equal(history.faviconDirectory(cache, home), "", JSON.stringify([cache, home]));

const faviconName = "a".repeat(64) + "-" + "0123456789abcdef" + ".png";
assert.ok(history.validFaviconFile(faviconName));
for (const name of ["", "../" + faviconName, faviconName + "\n", faviconName.toUpperCase(), "a".repeat(64) + ".png",
  "a".repeat(64) + "-0123456789abcdef.svg", "/tmp/" + faviconName, null])
  assert.equal(history.validFaviconFile(name), false, String(name));
// An older helper's line has no tone; it counts as "".
assert.deepEqual(history.faviconResult(0, '{"status": "ok", "file": "' + faviconName + '"}\n'), { status: "ok", file: faviconName, tone: "" });
for (const tone of ["", "dark", "light"])
  assert.deepEqual(history.faviconResult(0, JSON.stringify({ status: "ok", file: faviconName, tone }) + "\n"),
    { status: "ok", file: faviconName, tone });
assert.deepEqual(history.faviconResult(0, '{"status": "none"}\n'), { status: "none", file: "", tone: "" });
assert.deepEqual(history.faviconResult(0, '{"status": "retry"}\n'), { status: "retry", file: "", tone: "" });
for (const [code, output] of [
  [1, '{"status": "none"}\n'], [-1, ""], [0, ""], [0, '{"status": "none"}'], [0, '{"status": "none"}\n{"status": "none"}\n'],
  [0, '{"status": "ok", "file": "../../etc/passwd"}\n'], [0, '{"status": "ok"}\n'], [0, "[]\n"], [0, "null\n"],
  [0, '{"status": "maybe"}\n'], [0, "not json\n"],
  ...["Dark", "blue", null, 0, 1, true, [], {}].map((tone) => [0, JSON.stringify({ status: "ok", file: faviconName, tone }) + "\n"]),
  [1, JSON.stringify({ status: "ok", file: faviconName, tone: "dark" }) + "\n"],
]) assert.equal(history.faviconResult(code, output).status, "retry", JSON.stringify([code, output]));

// Favicon plates: colors are { r, g, b, a } in 0..1.
function hex(value, a = 1) {
  return { r: parseInt(value.slice(1, 3), 16) / 255, g: parseInt(value.slice(3, 5), 16) / 255,
    b: parseInt(value.slice(5, 7), 16) / 255, a };
}
function sameColor(actual, expected, message) {
  assert.ok(actual, message);
  for (const channel of ["r", "g", "b", "a"])
    assert.ok(Math.abs(actual[channel] - expected[channel]) < 1e-9, message + " (" + channel + ")");
}
assert.ok(Math.abs(history.relativeLuminance(hex("#ffffff")) - 1) < 1e-12);
assert.equal(history.relativeLuminance(hex("#000000")), 0);
assert.ok(Math.abs(history.relativeLuminance(hex("#808080")) - 0.2158605) < 1e-6);
assert.ok(Math.abs(history.contrastRatio(1, 0) - 21) < 1e-12);
assert.equal(history.contrastRatio(0.2, 0.2), 1);
sameColor(history.over(hex("#000000"), hex("#ffffff", 0.5)), { r: 0.5, g: 0.5, b: 0.5, a: 1 }, "half white over black");
sameColor(history.over(hex("#ff0000", 0.5), hex("#0000ff", 0.5)), { r: 1 / 3, g: 0, b: 2 / 3, a: 0.75 }, "translucent over translucent");
sameColor(history.over(hex("#000000", 0), hex("#000000", 0)), { r: 0, g: 0, b: 0, a: 0 }, "nothing over nothing");

// Omarchy's default menu selection is the text color at 8%, with the accent as text.
const darkTheme = {
  background: hex("#101315"), fallbackBackground: hex("#101315"), foreground: hex("#cacccc"),
  selectedBackground: hex("#cacccc", 0.08), selectedText: hex("#7aa2f7"),
};
const lightTheme = {
  background: hex("#fafafa"), fallbackBackground: hex("#fafafa"), foreground: hex("#383a42"),
  selectedBackground: hex("#383a42", 0.08), selectedText: hex("#4078f2"),
};
const surfaces = ["row", "selected", "preview"];
function plates(tone, theme) { return surfaces.map((surface) => history.faviconPlate(tone, theme, surface)); }

// Dark themes: dark icons get the text color as a light plate everywhere; light icons none.
for (const plate of plates("dark", darkTheme)) sameColor(plate, hex("#cacccc", 0.9), "dark icon on a dark theme");
assert.deepEqual(plates("light", darkTheme), [null, null, null]);
for (const tone of ["", undefined, "Dark", "blue"]) {
  assert.deepEqual(plates(tone, darkTheme), [null, null, null], String(tone));
  assert.deepEqual(plates(tone, lightTheme), [null, null, null], String(tone));
}
// Light themes: the mirror image.
for (const plate of plates("light", lightTheme)) sameColor(plate, hex("#383a42", 0.9), "light icon on a light theme");
assert.deepEqual(plates("dark", lightTheme), [null, null, null]);
// Text that does not contrast falls back to the background, then a neutral.
const dimDark = Object.assign({}, darkTheme, { foreground: hex("#6c7086") });
sameColor(history.faviconPlate("dark", dimDark, "row"), hex("#f0f0f0", 0.9), "dark icon, dim text");
const greyLight = Object.assign({}, lightTheme, { foreground: hex("#8a8a8a") });
sameColor(history.faviconPlate("light", greyLight, "row"), hex("#1c1c1e", 0.9), "light icon, grey text");
const midGrey = Object.assign({}, lightTheme, { background: hex("#7f7f7f"), fallbackBackground: hex("#7f7f7f"), foreground: hex("#ffffff") });
sameColor(history.faviconPlate("light", midGrey, "row"), hex("#1c1c1e", 0.9), "light icon on mid grey");
assert.equal(history.faviconPlate("dark", midGrey, "row"), null, "a dark icon reads on mid grey");

// A translucent card counts as its opaque color; a fully transparent one falls back
// to the theme background, then to black or white opposite the text.
for (const alpha of [0.4, 1]) {
  const theme = Object.assign({}, darkTheme, { background: hex("#101315", alpha) });
  sameColor(history.faviconBaseBackground(theme), hex("#101315"), "card at alpha " + alpha);
  for (const plate of plates("dark", theme)) sameColor(plate, hex("#cacccc", 0.9), "dark icon, card alpha " + alpha);
}
const clearCard = Object.assign({}, lightTheme, { background: hex("#fafafa", 0), fallbackBackground: hex("#202020") });
sameColor(history.faviconBaseBackground(clearCard), hex("#202020"), "transparent card, theme background");
const clearAll = Object.assign({}, darkTheme, { background: hex("#101315", 0), fallbackBackground: hex("#101315", 0) });
sameColor(history.faviconBaseBackground(clearAll), hex("#000000"), "transparent everything, light text");
sameColor(history.faviconBaseBackground(Object.assign({}, clearAll, { foreground: hex("#202020") })), hex("#ffffff"),
  "transparent everything, dark text");
sameColor(history.faviconPlate("dark", clearAll, "row"), hex("#cacccc", 0.9), "dark icon on a transparent dark card");

// An opaque selection changes only the selected row, and the plate is never the accent.
const brightAccent = Object.assign({}, darkTheme, { selectedBackground: hex("#7aa2f7"), selectedText: hex("#ffffff") });
assert.equal(history.faviconPlate("dark", brightAccent, "selected"), null, "a dark icon reads on a bright selection");
sameColor(history.faviconPlate("dark", brightAccent, "row"), hex("#cacccc", 0.9), "unselected rows keep their plate");
sameColor(history.faviconPlate("light", brightAccent, "selected"), hex("#101315", 0.9), "light icon on a bright selection");
assert.equal(history.faviconPlate("light", brightAccent, "row"), null);
const darkAccent = Object.assign({}, lightTheme, { selectedBackground: hex("#1e3a8a"), selectedText: hex("#ffffff") });
assert.equal(history.faviconPlate("light", darkAccent, "selected"), null, "a light icon reads on a dark selection");
sameColor(history.faviconPlate("dark", darkAccent, "selected"), hex("#fafafa", 0.9), "dark icon on a dark selection");
const translucentAccent = Object.assign({}, darkTheme, { selectedBackground: hex("#7aa2f7", 0.3), selectedText: hex("#7aa2f7") });
sameColor(history.faviconPlate("dark", translucentAccent, "selected"), hex("#cacccc", 0.9), "dark icon on a translucent selection");
for (const theme of [darkTheme, lightTheme, brightAccent, darkAccent, translucentAccent, dimDark, greyLight, midGrey, clearAll])
  for (const tone of ["dark", "light"]) {
    const plate = history.faviconPlate(tone, theme, "selected");
    if (!plate) continue;
    const accent = theme.selectedText;
    assert.ok(Math.abs(plate.r - accent.r) + Math.abs(plate.g - accent.g) + Math.abs(plate.b - accent.b) > 1e-6,
      "a selected row's plate used the accent");
  }
// The preview pane's lighter tint: a light icon on a mid-light theme.
const paleTheme = { background: hex("#c8c8c8"), fallbackBackground: hex("#c8c8c8"), foreground: hex("#202020"),
  selectedBackground: hex("#202020", 0.08), selectedText: hex("#2050c0") };
sameColor(history.faviconPlate("light", paleTheme, "preview"), hex("#202020", 0.9), "light icon in a pale preview");
assert.ok(history.relativeLuminance(history.faviconSurface(paleTheme, "preview"))
  > history.relativeLuminance(history.faviconSurface(paleTheme, "row")), "the preview tint is lighter than the row tint");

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

// Pin names: single line, control characters removed, trimmed, at most 120 code units.
assert.equal(history.normalizePinName("  Deploy\r\nnotes\tv2\u2028end  "), "Deploy notes v2 end");
assert.equal(history.normalizePinName("a\u0000b\u0007c\u007fd\u009fe\u001b[31m"), "abcde[31m");
assert.equal(history.normalizePinName(" \t\n "), "");
assert.equal(history.normalizePinName(42), "");
assert.equal(history.normalizePinName("x".repeat(200)).length, history.maxPinNameLength);
// A cut never leaves half of a surrogate pair or trailing whitespace.
assert.equal(history.normalizePinName("x".repeat(119) + "😀"), "x".repeat(119));
assert.equal(history.normalizePinName("x".repeat(118) + " 😀"), "x".repeat(118));
assert.equal(history.normalizePinName("<b>bold</b> &amp;"), "<b>bold</b> &amp;");

const pinnedAt = "2026-11-26T12:00:00.000Z";
const imageHash = "a".repeat(64);
const imageSource = "/home/user/.local/state/omarchy/clipboard-images/capture.png";
const imageCopy = "/home/user/.local/state/omarchy/clipboard-plus-pins/" + imageHash + ".png";
const fileSource = "/home/user/Pictures/photo one.png";
const fileUriText = "file:///home/user/Pictures/photo%20one.png";

let pinList = [];
let added = history.addPin(pinList, { type: "text", text: "alpha secret" }, { pinnedAt });
assert.equal(added.status, "ok");
pinList = added.pins;
added = history.addPin(pinList, { type: "image", path: imageCopy, mime: "image/png", capturedAt: "2026-11-26 10:00" },
  { pinnedAt, sourcePath: imageSource });
assert.equal(added.status, "ok");
pinList = added.pins;
added = history.addPin(pinList, { type: "text", text: fileUriText }, { pinnedAt, name: " Photo\n" });
assert.equal(added.status, "ok");
pinList = added.pins;
// Newest first; the name is normalized on the way in.
assert.deepEqual(pinList.map((pin) => pin.entry.type), ["text", "image", "text"]);
assert.equal(pinList[0].name, "Photo");
assert.equal(pinList[2].entry.text, "alpha secret");
// Duplicates match by entry key, a single file's path, or an image's original location.
assert.equal(history.addPin(pinList, { type: "text", text: "alpha secret" }, { pinnedAt }).status, "duplicate");
assert.equal(history.addPin(pinList, { type: "image", path: imageSource, mime: "image/png" }, { pinnedAt }).status, "duplicate");
assert.equal(history.addPin(pinList, { type: "text", text: "file://" + fileSource.replace(" ", "%20") + "\n" }, { pinnedAt }).status,
  "duplicate");
assert.equal(history.findPinIndex(pinList, { type: "image", path: imageSource, mime: "image/png" }), 1);
// Stock capture names images by content hash, so the same bytes captured again match the pin.
assert.equal(history.findPinIndex(pinList,
  { type: "image", path: "/elsewhere/clipboard-images/" + imageHash + ".png", mime: "image/png" }), 1);
assert.equal(history.findPinIndex(pinList,
  { type: "image", path: "/elsewhere/clipboard-images/" + "c".repeat(64) + ".png", mime: "image/png" }), -1);
assert.equal(history.findPinIndex(pinList, "alpha secret"), 2);
assert.equal(history.findPinIndex(pinList, "not pinned"), -1);
assert.equal(history.findPinByKey(pinList, "text:alpha secret"), 2);
assert.equal(history.findPinByKey(pinList, ""), -1);
// Oversized and placeholder entries cannot be pinned; their payload is not retained.
assert.equal(history.addPin([], { type: "text", text: "x".repeat(history.maxEntryTextLength + 1) }, { pinnedAt }).status, "oversized");
assert.equal(history.addPin([], { type: "text", text: "", oversized: true, originalLength: history.maxEntryTextLength + 1 },
  { pinnedAt }).status, "invalid");
assert.equal(history.addPin([], { type: "text", text: "  " }, { pinnedAt }).status, "invalid");
assert.equal(history.addPin([], { type: "text", text: "no timestamp" }, {}).status, "invalid");
// Only image pins carry a source path; a copied file URI stays a plain text payload.
assert.equal(history.addPin([], { type: "text", text: "relative source" }, { pinnedAt, sourcePath: "/tmp/x.png" }).status, "invalid");
assert.equal(history.addPin([], { type: "text", text: fileUriText }, { pinnedAt, sourcePath: fileSource }).status, "invalid");
assert.equal(history.addPin([], { type: "image", path: imageCopy, mime: "image/png" }, { pinnedAt, sourcePath: "relative.png" }).status,
  "invalid");

// The cap is 50; a full list is refused without changing it.
const fullPins = [];
for (let index = 0; index < history.maxPins; index++)
  fullPins.push({ entry: { type: "text", text: "pin " + index }, pinnedAt });
const full = history.addPin(fullPins, { type: "text", text: "one more" }, { pinnedAt });
assert.equal(full.status, "full");
assert.equal(full.pins.length, history.maxPins);
assert.equal(history.addPin(fullPins, { type: "text", text: "pin 3" }, { pinnedAt }).status, "duplicate");
assert.equal(history.validatePins({ version: 1, pins: fullPins }).status, "ok");
assert.equal(history.validatePins({ version: 1, pins: fullPins.concat({ entry: "extra", pinnedAt }) }).status, "oversized");

// Serialization round-trips through the parser and stores only stock-format entries.
const serializedPins = history.serializePins(pinList);
assert.equal(serializedPins.status, "ok");
const storedPins = JSON.parse(serializedPins.text);
assert.equal(storedPins.version, 1);
assert.deepEqual(storedPins.pins[1], {
  entry: { type: "image", path: imageCopy, mime: "image/png", capturedAt: "2026-11-26 10:00" },
  pinnedAt,
  sourcePath: imageSource,
});
assert.deepEqual(storedPins.pins[2], { entry: { type: "text", text: "alpha secret" }, pinnedAt });
assert.equal(storedPins.pins[0].name, "Photo");
assert.ok(serializedPins.text.endsWith("}\n"));
const reparsedPins = history.parsePins(serializedPins.text);
assert.equal(reparsedPins.status, "ok");
assert.deepEqual(reparsedPins.pins, serializedPins.pins);

// The caller reads a missing file as no pins. An existing file must validate
// completely, even when empty, or the whole file is refused (and stays read-only)
// rather than partially repaired.
assert.deepEqual(history.parsePins(""), { status: "invalid", pins: [] });
assert.deepEqual(history.parsePins(" \n"), { status: "invalid", pins: [] });
for (const corrupt of [
  "{", "[]", "null", JSON.stringify({ version: 2, pins: [] }), JSON.stringify({ pins: [] }),
  JSON.stringify({ version: 1, pins: {} }),
  JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt: 5 }] }),
  JSON.stringify({ version: 1, pins: [{ entry: "text" }] }),
  JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt: "a\nb" }] }),
  JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt, name: 7 }] }),
  JSON.stringify({ version: 1, pins: [{ entry: { type: "image", path: "relative.png" }, pinnedAt }] }),
  JSON.stringify({ version: 1, pins: [{ entry: { type: "text", text: "", oversized: true, originalLength: 2000000 }, pinnedAt }] }),
  JSON.stringify({ version: 1, pins: [{ entry: "same", pinnedAt }, { entry: { type: "text", text: "same" }, pinnedAt }] }),
]) {
  assert.equal(history.parsePins(corrupt).status, "invalid", corrupt);
}
assert.equal(history.parsePins(" ".repeat(history.maxPinsFileBytes) + "{}").status, "oversized");
assert.equal(history.parsePins(JSON.stringify({ version: 1, pins: [{ entry: "x".repeat(history.maxEntryTextLength + 1), pinnedAt }] })).status,
  "oversized");
assert.equal(history.serializePins([{ entry: "ok", pinnedAt: "" }]).status, "invalid");

// Rename changes only the name; empty restores the default title.
const renamed = history.renamePin(pinList, 2, "  Work\tlogin ");
assert.equal(renamed.status, "ok");
assert.equal(renamed.pins[2].name, "Work login");
assert.equal(renamed.pins[2].entry, pinList[2].entry);
assert.equal(pinList[2].name, "");
assert.equal(history.renamePin(renamed.pins, 2, " \n ").pins[2].name, "");
assert.equal(history.renamePin(pinList, 9, "x").status, "invalid");
assert.equal(history.removePinAt(pinList, 1).length, 2);
assert.equal(history.removePinAt(pinList, 7).length, 3);

// Pinned image files are released only when no other pin references them.
assert.equal(history.pinImagePath(pinList[1]), imageCopy);
assert.equal(history.pinImagePath(pinList[0]), "");
assert.equal(history.pinImagePath(pinList[2]), "");
assert.equal(history.pinImageReferenced(history.removePinAt(pinList, 1), imageCopy), false);
assert.equal(history.pinImageReferenced(pinList, imageCopy), true);
assert.equal(history.pinImageReferenced(pinList, ""), false);

// Display: matching pins first, hidden history duplicates, names searchable, counts complete.
const pinHistory = parsedEntries([
  "beta",
  "alpha secret",
  { type: "image", path: imageSource, mime: "image/png" },
  fileUriText,
  "#ff0000",
  "https://example.com/page",
]);
const preparedPinHistory = history.prepareRows(pinHistory);
const preparedPinList = history.preparePins(renamed.pins);
const hiddenKeys = history.pinnedKeySet(renamed.pins);
assert.deepEqual(preparedPinList.map((row) => [row.pinned, row.pinIndex, row.index]), [[true, 0, -1], [true, 1, -1], [true, 2, -1]]);
assert.equal(preparedPinList[0].previewText, "photo one.png");
assert.equal(preparedPinList[0].previewImage, fileSource);
assert.equal(preparedPinList[0].path, fileSource);
assert.equal(preparedPinList[0].entryType, "file");
assert.equal(preparedPinList[1].previewImage, imageCopy);
assert.equal(preparedPinList[2].name, "Work login");
let sections = history.displaySections(preparedPinList, preparedPinHistory, "", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.pinIndex), [0, 1, 2]);
assert.deepEqual(sections.recent.map((row) => row.index), [0, 4, 5]);
assert.equal(sections.recentCount, 3);
assert.equal(sections.total, 6);
sections = history.displaySections(preparedPinList, preparedPinHistory, "work LOGIN", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.pinIndex), [2]);
assert.equal(sections.total, 1);
sections = history.displaySections(preparedPinList, preparedPinHistory, "secret", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.pinIndex), [2]);
assert.deepEqual(sections.recent, []);
sections = history.displaySections(preparedPinList, preparedPinHistory, "photo", 60, "images", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.pinIndex), [0]);
sections = history.displaySections(preparedPinList, preparedPinHistory, "", 60, "colors", hiddenKeys);
assert.deepEqual([sections.pinned.length, sections.recent.map((row) => row.index)], [0, [4]]);
sections = history.displaySections(preparedPinList, preparedPinHistory, "", 1, "all", hiddenKeys);
assert.deepEqual([sections.pinned.length, sections.recent.length, sections.recentCount, sections.total], [3, 1, 3, 6]);
// Without pins, the display is exactly the history display.
sections = history.displaySections([], preparedPinHistory, "", 60, "all", history.pinnedKeySet([]));
assert.deepEqual(sections.recent, history.displayRows(preparedPinHistory, "", 60, "all"));
assert.equal(sections.total, history.matchCount(preparedPinHistory, "", "all"));
assert.equal(history.sectionCaption("pinned", 3), "PINNED · 3");
assert.equal(history.previewCaption("image", 2, 3, true), "IMAGE · PINNED 2 OF 3");
assert.equal(history.previewCaption("link", 1, 9, false), "LINK · 1 OF 9");
assert.equal(history.sectionCaption("recent", 12), "RECENT · 12");

// Deleting a pin also removes its history copies; unrelated and invalid records stay.
const withoutCopies = history.removePinnedFromHistory(pinHistory.concat([{ type: "bogus" }]), renamed.pins[1]);
assert.equal(withoutCopies.length, pinHistory.length);
assert.ok(withoutCopies.every((entry) => entry.path !== imageSource));
assert.equal(history.removePinnedFromHistory(pinHistory, renamed.pins[0]).length, pinHistory.length - 1);
assert.equal(history.removePinnedFromHistory(pinHistory, renamed.pins[2])[1].type, "image");

// Only an entry whose every non-empty line is one file:// URI is a copied file.
// Prose containing a file:// line is ordinary text: it neither hides nor deletes
// the copied file's history entry, nor collides with it in the pins file.
const copiedFile = "file:///tmp/report%20final.png";
const proseWithFile = "Attach this:\n" + copiedFile + "\nthanks";
const otherProse = "See\n" + copiedFile;
assert.deepEqual(history.entryMatchKeys({ type: "text", text: copiedFile + "\n" }),
  ["text:" + copiedFile + "\n", "file:/tmp/report final.png"]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: proseWithFile }), ["text:" + proseWithFile]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: copiedFile + "\nfile:///tmp/b.png" }),
  ["text:" + copiedFile + "\nfile:///tmp/b.png"]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: "  \n" + copiedFile + "\r\n\n" }).length, 2);
let proseList = history.addPin([], proseWithFile, { pinnedAt }).pins;
assert.equal(history.addPin(proseList, otherProse, { pinnedAt }).status, "ok");
assert.equal(history.addPin(proseList, copiedFile, { pinnedAt }).status, "ok");
proseList = history.addPin(proseList, otherProse, { pinnedAt }).pins;
proseList = history.addPin(proseList, copiedFile, { pinnedAt }).pins;
assert.equal(history.validatePins({ version: 1, pins: proseList }).status, "ok");
assert.equal(history.parsePins(history.serializePins(proseList).text).status, "ok");
const proseHistory = parsedEntries([copiedFile, proseWithFile, "unrelated"]);
assert.deepEqual(history.removePinnedFromHistory(proseHistory, proseList[2]).map((entry) => entry.text),
  [copiedFile, "unrelated"]);
const proseOnlyKeys = history.pinnedKeySet([proseList[2]]);
assert.deepEqual(history.displayRows(history.prepareRows(proseHistory), "", 60, "all", proseOnlyKeys).map((row) => row.index),
  [0, 2]);
assert.equal(history.findPinIndex(proseList, copiedFile + "\n"), 0);

assert.equal(history.clearHistoryMessage(0), "Delete entire clipboard history?");
assert.equal(history.clearHistoryMessage(1), "Delete clipboard history? 1 pinned entry is kept.");
assert.equal(history.clearHistoryMessage(3), "Delete clipboard history? 3 pinned entries are kept.");

console.log("clipboard history model: ok");
