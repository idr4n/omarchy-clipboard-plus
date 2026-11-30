#!/usr/bin/env node

const assert = require("node:assert/strict");
const history = require("../ClipboardHistory.js");
const icons = require("../Icons.js");

// Clipboard.qml's HugeIcon renders these trusted paths as inline SVG on the shared
// 24-unit grid, so path data must stay plain SVG path commands (no quotes or markup).
assert.equal(icons.viewBox, 24);
assert.equal(icons.strokeWidth, 1.5);
for (const name of ["search", "pin", "text", "link", "image", "color", "folder", "clipboard", "check", "add"]) {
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

// Whole-entry Markdown links keep the original payload and the exact open target.
const markdownUrl = "https://EXAMPLE.org/wiki/Foo_(bar)#Top";
const markdownText = "  [  A guide · 資料  ](" + markdownUrl + ")\n";
assert.deepEqual(history.markdownLink(markdownText), { label: "A guide · 資料", url: markdownUrl, target: markdownUrl });
const markdownEntries = parsedEntries([markdownText]);
const markdownRow = history.prepareRows(markdownEntries)[0];
assert.equal(markdownRow.entryType, "link");
assert.equal(markdownRow.linkUrl, markdownUrl);
assert.equal(markdownRow.linkDomain, "example.org");
assert.equal(markdownRow.faviconHost, "example.org");
assert.equal(history.entryText(markdownEntries, 0), markdownText);
for (const query of ["A guide", "Foo_(bar)"]) {
  assert.equal(history.displayRows([markdownRow], query, 5, "links").length, 1);
}
for (const [label, url, target] of [
  ["Read [more]", "https://example.org/a", "https://example.org/a"],
  ["Foo", "https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ["x", "example.com/p", "https://example.com/p"],
  ["x", "outer.example/go?next=https://inner.example/x", "https://outer.example/go?next=https://inner.example/x"],
]) {
  assert.deepEqual(history.markdownLink("[" + label + "](" + url + ")"), { label, url, target });
}
// Escaped brackets stay in the label without their backslashes.
assert.deepEqual(history.markdownLink("[Stage \\] done](https://example.org/run)"),
  { label: "Stage ] done", url: "https://example.org/run", target: "https://example.org/run" });
assert.deepEqual(history.markdownLink("[\\[draft\\] notes](https://example.org/n)"),
  { label: "[draft] notes", url: "https://example.org/n", target: "https://example.org/n" });
for (const url of ["example.org/docs", "https://example.org:8443/", "https://user@example.org/"]) {
  const row = history.prepareRows(parsedEntries(["[Site](" + url + ")"]))[0];
  assert.equal(row.linkUrl, url === "example.org/docs" ? "https://example.org/docs" : url);
  assert.equal(row.faviconHost, "");
}
for (const text of [
  "see [A](https://example.org)", "[A](https://example.org) later",
  "[A](https://example.org/) [B](example.net)", "[A](https://example.org/)[B](example.net)",
  "[A](https://example.org/),[B](example.net)", "![A](example.org)", "[A][id]", "[  ](example.org)", "[A\nB](example.org)",
  "[A\u2028B](example.org)", "[A]( example.org)", "[A](example.org )",
  "[A](file:///tmp/x)", "[A](https://example.org/\u0000)", "[A](<example.org>)",
  "[Read](https://example.org/a)tail)", "[a](https://x.com)[b](https://y.com)",
  "![alt](https://x.com/a.png)", "[a]b](https://x.com)", "[a](https://x.com/a(b)",
  "[x](javascript:alert(1))", "[x](file:///etc/passwd)", "[x](" + "example.com/".padEnd(8185, "a") + ")",
  "[[One](https://example.net) [Two](https://example.org)](https://example.com)",
  "[See [One](https://example.net)](https://example.com)", "[A](https://example.org/a\u0085b)",
  "[A](https://example.org/a\rb)", "[Stage \\](https://example.org/run)",
]) {
  assert.equal(history.markdownLink(text), null, text);
  assert.equal(history.prepareRows(parsedEntries([text]))[0].entryType, "text", text);
}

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

// A tracked surviving entry reports its new index through deduplication and the cap.
{
  const abc = ["alpha", "beta", "gamma"];
  const text = value => ({ type: "text", text: value });
  // Promoting beta (a duplicate before gamma) keeps gamma at index 2.
  assert.equal(history.addEntry(abc, text("beta"), 50, 2).retainedIndex, 2);
  assert.equal(history.addEntry(abc, text("beta"), 50, 0).retainedIndex, 1);
  // A new entry shifts every survivor down by one.
  assert.equal(history.addEntry(abc, text("delta"), 50, 1).retainedIndex, 2);
  // The tracked entry itself removed by deduplication, or dropped by the cap.
  assert.equal(history.addEntry(abc, text("beta"), 50, 1).retainedIndex, undefined);
  assert.equal(history.addEntry(abc, text("delta"), 3, 2).retainedIndex, undefined);
  assert.equal(history.addEntry(abc, text("delta"), 3, 1).retainedIndex, 2);
  // Nothing tracked, nothing reported.
  assert.equal(history.addEntry(abc, text("delta"), 50).retainedIndex, undefined);
}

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

// Store constants and removed v1 write helpers.
assert.equal(history.storeFileVersion, 2);
assert.equal(history.maxLists, 100);
assert.equal(history.maxListItems, 100);
assert.equal(history.maxSavedItems, 1000);
assert.equal(history.maxListNameLength, 40);
assert.equal(history.reservedListName, "Clipboard");
assert.equal(history.maxPins, 50);
assert.equal(history.maxPinNameLength, 120);
assert.equal(history.maxPinsFileBytes, history.maxHistoryFileBytes);
for (const removedName of ["serializePins", "addPin", "removePinAt", "renamePin", "pinImageReferenced"]) {
  assert.equal(history[removedName], undefined, removedName);
}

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

// List names: same whitespace/control cleanup, trimmed, NEVER truncated; validated to 1..40 units.
assert.equal(history.normalizeListName("  Deploy\r\nnotes\tv2\u2028end\u2029  "), "Deploy notes v2 end");
assert.equal(history.normalizeListName("a\u0000b\u0007c\u007fd\u009fe\u001b[31m"), "abcde[31m");
assert.equal(history.normalizeListName(" \t\r\n\u0085 "), "");
assert.equal(history.normalizeListName(42), "");
assert.equal(history.normalizeListName(null), "");
assert.equal(history.normalizeListName("x".repeat(200)).length, 200);

const savedAt = "2026-11-26T12:00:00.000Z";
const createdAt = "2026-11-27T18:05:00.000Z";
const imageHash = "a".repeat(64);
const secondImageHash = "b".repeat(64);
const thirdImageHash = "d".repeat(64);
const imageSource = "/home/user/.local/state/omarchy/clipboard-images/capture.png";
const imageCopy = "/home/user/.local/state/omarchy/clipboard-plus-pins/" + imageHash + ".png";
const secondImageCopy = "/home/user/.local/state/omarchy/clipboard-plus-pins/" + secondImageHash + ".png";
const thirdImageCopy = "/home/user/.local/state/omarchy/clipboard-plus-pins/" + thirdImageHash + ".png";
const fileSource = "/home/user/Pictures/photo one.png";
const fileUriText = "file:///home/user/Pictures/photo%20one.png";

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

// List-name validation rules.
{
  let namedStore = history.emptyStore();
  const created = history.createList(namedStore, "  Work\tItems ", { createdAt, id: "lwork" });
  assert.equal(created.status, "ok");
  assert.equal(created.listId, "lwork");
  namedStore = created.store;
  assert.equal(namedStore.lists[0].name, "Work Items");

  assert.equal(history.listNameStatus(namedStore, ""), "name-empty");
  assert.equal(history.listNameStatus(namedStore, " \t\r\n\u0000 "), "name-empty");
  assert.equal(history.listNameStatus(namedStore, null), "name-empty");
  assert.equal(history.listNameStatus(namedStore, 123), "name-empty");
  assert.equal(history.listNameStatus(namedStore, "x".repeat(40)), "ok");
  assert.equal(history.listNameStatus(namedStore, "  " + "x".repeat(40) + "\n"), "ok");
  assert.equal(history.listNameStatus(namedStore, "x".repeat(41)), "name-too-long");
  assert.equal(history.listNameStatus(namedStore, "Clipboard"), "name-reserved");
  assert.equal(history.listNameStatus(namedStore, "clipboard"), "name-reserved");
  assert.equal(history.listNameStatus(namedStore, "  CLIPBOARD\t "), "name-reserved");
  assert.equal(history.listNameStatus(namedStore, "ClIpBoArD"), "name-reserved");
  assert.equal(history.listNameStatus(namedStore, "work items"), "name-taken");
  assert.equal(history.listNameStatus(namedStore, "  WORK\nITEMS "), "name-taken");
  assert.equal(history.listNameStatus(namedStore, "work items", "lwork"), "ok");
  assert.equal(history.listNameStatus(namedStore, "work items", "lother"), "name-taken");
}

{
  const label = "A".repeat(130);
  const entry = "[" + label + "](https://example.org)";
  const empty = history.createList(history.emptyStore(), "Work", { createdAt: savedAt, id: "lwork" }).store;
  const pinned = history.pinEntry(empty, entry, { savedAt });
  const listed = history.addEntryToList(empty, "lwork", entry, { savedAt });
  for (const result of [pinned, listed]) {
    assert.equal(result.store.items[0].name, label.slice(0, 120));
    assert.equal(result.store.items[0].entry.text, entry);
  }
  assert.equal(history.pinEntry(empty, entry, { savedAt, name: "" }).store.items[0].name, label.slice(0, 120));
  const cleared = history.renameItem(listed.store, listed.itemId, "").store;
  assert.equal(history.pinEntry(cleared, entry, { savedAt }).store.items[0].name, "");
  const named = history.pinEntry(empty, entry, { savedAt, name: "Custom" });
  assert.equal(history.addEntryToList(named.store, "lwork", entry, { savedAt }).store.items[0].name, "Custom");
}

// Pinning on the v2 store: newest first, name normalization, match keys, limits, and compatibility with pin helpers.
let store = history.emptyStore();
assert.deepEqual(store, { items: [], pinned: [], lists: [] });
let added = history.pinEntry(store, { type: "text", text: "alpha secret" }, { savedAt, id: "ia1" });
assert.equal(added.status, "ok");
assert.equal(added.itemId, "ia1");
store = added.store;
added = history.pinEntry(store, { type: "image", path: imageCopy, mime: "image/png", capturedAt: "2026-11-26 10:00" },
  { savedAt, sourcePath: imageSource, id: "ib2" });
assert.equal(added.status, "ok");
assert.equal(added.itemId, "ib2");
store = added.store;
added = history.pinEntry(store, { type: "text", text: fileUriText }, { savedAt, name: " Photo\n", id: "ic3" });
assert.equal(added.status, "ok");
assert.equal(added.itemId, "ic3");
store = added.store;

let pinList = history.storePins(store);
assert.deepEqual(pinList.map((pin) => [pin.id, pin.entry.type]), [["ic3", "text"], ["ib2", "image"], ["ia1", "text"]]);
assert.equal(pinList[0].name, "Photo");
assert.equal(pinList[0].savedAt, savedAt);
assert.equal(pinList[2].entry.text, "alpha secret");

// Duplicates match by entry key, a single file's path, an image's original location, or image content hash.
assert.deepEqual(history.pinEntry(store, { type: "text", text: "alpha secret" }, { savedAt }),
  { status: "duplicate", store, itemId: "" });
assert.deepEqual(history.pinEntry(store, { type: "image", path: imageSource, mime: "image/png" }, { savedAt }),
  { status: "duplicate", store, itemId: "" });
assert.deepEqual(history.pinEntry(store,
  { type: "image", path: "/elsewhere/clipboard-images/" + imageHash + ".png", mime: "image/png" }, { savedAt }),
  { status: "duplicate", store, itemId: "" });
assert.deepEqual(history.pinEntry(store, { type: "text", text: "file://" + fileSource.replace(" ", "%20") + "\n" }, { savedAt }),
  { status: "duplicate", store, itemId: "" });

assert.equal(history.findSavedItem(store, { type: "image", path: imageSource, mime: "image/png" }), "ib2");
assert.equal(history.findSavedItem(store,
  { type: "image", path: "/elsewhere/clipboard-images/" + imageHash + ".png", mime: "image/png" }), "ib2");
assert.equal(history.findSavedItem(store,
  { type: "image", path: "/elsewhere/clipboard-images/" + "c".repeat(64) + ".png", mime: "image/png" }), "");
assert.equal(history.findSavedItem(store, "alpha secret"), "ia1");
assert.equal(history.findSavedItem(store, "file://" + fileSource.replace(" ", "%20") + "\n"), "ic3");
assert.equal(history.findSavedItem(store, "not saved"), "");
assert.equal(history.findSavedItem(store, { type: "text", text: "", oversized: true, originalLength: 2000000 }), "");
assert.equal(history.findSavedItem(null, "alpha secret"), "");

assert.equal(history.findPinIndex(pinList, { type: "image", path: imageSource, mime: "image/png" }), 1);
assert.equal(history.findPinIndex(pinList,
  { type: "image", path: "/elsewhere/clipboard-images/" + imageHash + ".png", mime: "image/png" }), 1);
assert.equal(history.findPinIndex(pinList,
  { type: "image", path: "/elsewhere/clipboard-images/" + "c".repeat(64) + ".png", mime: "image/png" }), -1);
assert.equal(history.findPinIndex(pinList, "alpha secret"), 2);
assert.equal(history.findPinIndex(pinList, "not pinned"), -1);
assert.equal(history.findPinByKey(pinList, "text:alpha secret"), 2);
assert.equal(history.findPinByKey(pinList, ""), -1);

// Oversized, placeholder, blank, bad-timestamp, bad-sourcePath, and bad/taken-ID inputs are refused.
const emptyFrozen = deepFreeze(history.emptyStore());
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "x".repeat(history.maxEntryTextLength + 1) }, { savedAt }),
  { status: "oversized", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen,
  { type: "text", text: "", oversized: true, originalLength: history.maxEntryTextLength + 1 }, { savedAt }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "  " }, { savedAt }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "no timestamp" }, {}),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "bad timestamp" }, { savedAt: "a\nb" }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "bad timestamp" }, { savedAt: "t".repeat(65) }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "bad name" }, { savedAt, name: 7 }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: "relative source" }, { savedAt, sourcePath: "/tmp/x.png" }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "text", text: fileUriText }, { savedAt, sourcePath: fileSource }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
assert.deepEqual(history.pinEntry(emptyFrozen, { type: "image", path: imageCopy, mime: "image/png" },
  { savedAt, sourcePath: "relative.png" }),
  { status: "invalid", store: emptyFrozen, itemId: "" });
for (const badId of ["", "i", "I1", "1abc", "i-1", "i_1", "i" + "a".repeat(16), null, 42]) {
  assert.deepEqual(history.pinEntry(emptyFrozen, "valid text", { savedAt, id: badId }),
    { status: "invalid", store: emptyFrozen, itemId: "" }, String(badId));
  assert.deepEqual(history.createList(emptyFrozen, "Work", { createdAt, id: badId }),
    { status: "invalid", store: emptyFrozen, listId: "" }, String(badId));
}

// IDs are unique across items AND lists together; random IDs regenerate on collision.
{
  let idStore = history.createList(store, "Ops", { createdAt, id: "lops" }).store;
  // Item cannot take an existing item ID or list ID; list cannot take an existing list ID or item ID.
  assert.equal(history.pinEntry(idStore, "brand new", { savedAt, id: "ia1" }).status, "invalid");
  assert.equal(history.pinEntry(idStore, "brand new", { savedAt, id: "lops" }).status, "invalid");
  assert.equal(history.createList(idStore, "Second", { createdAt, id: "lops" }).status, "invalid");
  assert.equal(history.createList(idStore, "Second", { createdAt, id: "ia1" }).status, "invalid");
  assert.equal(history.addEntryToList(idStore, "lops", "brand new", { savedAt, id: "ia1" }).status, "invalid");
  assert.equal(history.addEntryToList(idStore, "lops", "brand new", { savedAt, id: "lops" }).status, "invalid");
  // Even when matching an existing entry, a taken explicit ID is refused.
  assert.equal(history.pinEntry(idStore, "alpha secret", { savedAt, id: "ib2" }).status, "invalid");

  // Random ID format ("i" / "l" + 7 [0-9a-z] chars) and collision regeneration.
  const originalRandom = Math.random;
  try {
    let calls = 0;
    Math.random = () => {
      calls++;
      // First 7 chars all '0' ("i0000000"), next 7 chars also '0' (collision!), then '1' ("i1111111").
      return calls <= 14 ? 0 : (1 / 36 + 1e-9);
    };
    const firstRandom = history.pinEntry(history.emptyStore(), "first random", { savedAt });
    assert.equal(firstRandom.status, "ok");
    assert.equal(firstRandom.itemId, "i0000000");
    const secondRandom = history.pinEntry(firstRandom.store, "second random", { savedAt });
    assert.equal(secondRandom.status, "ok");
    assert.equal(secondRandom.itemId, "i1111111");
  } finally {
    Math.random = originalRandom;
  }
  const autoItem = history.pinEntry(history.emptyStore(), "auto item", { savedAt });
  assert.match(autoItem.itemId, /^i[0-9a-z]{7}$/);
  const autoList = history.createList(autoItem.store, "Auto", { createdAt });
  assert.match(autoList.listId, /^l[0-9a-z]{7}$/);
}

// Pin cap (50): a full pin list refuses a 51st pin without mutating, while an already-pinned entry returns "duplicate".
{
  let fullPinStore = history.emptyStore();
  for (let index = 0; index < history.maxPins; index++) {
    const res = history.pinEntry(fullPinStore, { type: "text", text: "pin " + index }, { savedAt, id: "p" + index });
    assert.equal(res.status, "ok");
    fullPinStore = res.store;
  }
  deepFreeze(fullPinStore);
  const full = history.pinEntry(fullPinStore, { type: "text", text: "one more" }, { savedAt });
  assert.deepEqual(full, { status: "full", store: fullPinStore, itemId: "" });
  assert.equal(history.pinEntry(fullPinStore, { type: "text", text: "pin 3" }, { savedAt }).status, "duplicate");
  // An unpinned item in a list also hits "full" via both pinItem and pinEntry.
  let withExtraList = history.createList(fullPinStore, "Extra", { createdAt, id: "lextra" }).store;
  withExtraList = history.addEntryToList(withExtraList, "lextra", "list only", { savedAt, id: "ilistonly" }).store;
  deepFreeze(withExtraList);
  assert.deepEqual(history.pinItem(withExtraList, "ilistonly"), { status: "full", store: withExtraList });
  assert.deepEqual(history.pinEntry(withExtraList, "list only", { savedAt }),
    { status: "full", store: withExtraList, itemId: "" });
}

// v1 validation and parsing stay intact for migration, and parseStore migrates real v1 documents deterministically.
{
  const fullV1Pins = Array.from({ length: history.maxPins }, (_, i) => ({
    entry: { type: "text", text: "pin " + i },
    pinnedAt: savedAt,
  }));
  assert.equal(history.validatePins({ version: 1, pins: fullV1Pins }).status, "ok");
  assert.equal(history.validatePins({ version: 1, pins: fullV1Pins.concat({ entry: "extra", pinnedAt: savedAt }) }).status,
    "oversized");

  assert.deepEqual(history.parsePins(""), { status: "invalid", pins: [] });
  assert.deepEqual(history.parsePins(" \n"), { status: "invalid", pins: [] });
  for (const corrupt of [
    "{", "[]", "null", JSON.stringify({ version: 2, pins: [] }), JSON.stringify({ pins: [] }),
    JSON.stringify({ version: 1, pins: {} }),
    JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt: 5 }] }),
    JSON.stringify({ version: 1, pins: [{ entry: "text" }] }),
    JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt: "a\nb" }] }),
    JSON.stringify({ version: 1, pins: [{ entry: "text", pinnedAt: savedAt, name: 7 }] }),
    JSON.stringify({ version: 1, pins: [{ entry: { type: "image", path: "relative.png" }, pinnedAt: savedAt }] }),
    JSON.stringify({ version: 1, pins: [{ entry: { type: "text", text: "", oversized: true, originalLength: 2000000 }, pinnedAt: savedAt }] }),
    JSON.stringify({ version: 1, pins: [{ entry: "same", pinnedAt: savedAt }, { entry: { type: "text", text: "same" }, pinnedAt: savedAt }] }),
  ]) {
    assert.equal(history.parsePins(corrupt).status, "invalid", corrupt);
    const parsedStore = history.parseStore(corrupt);
    assert.equal(parsedStore.status, "invalid", corrupt);
    assert.equal(parsedStore.migrated, false, corrupt);
    assert.deepEqual(parsedStore.store, history.emptyStore(), corrupt);
  }
  assert.equal(history.parsePins(" ".repeat(history.maxPinsFileBytes) + "{}").status, "oversized");
  assert.equal(history.parsePins(JSON.stringify({
    version: 1,
    pins: [{ entry: "x".repeat(history.maxEntryTextLength + 1), pinnedAt: savedAt }],
  })).status, "oversized");

  // Migration of a realistic v1 document (named file URI, image with sourcePath + capturedAt, color text, plain text).
  const v1Raw = JSON.stringify({
    version: 1,
    pins: [
      { entry: { type: "text", text: fileUriText }, name: " Photo\n", pinnedAt: "2026-11-26T12:03:00.000Z" },
      {
        entry: { type: "image", path: imageCopy, mime: "image/png", capturedAt: "2026-11-26 10:00" },
        pinnedAt: "2026-11-26T12:02:00.000Z",
        sourcePath: imageSource,
      },
      { entry: { type: "text", text: "#7aa2f7" }, name: "Accent", pinnedAt: "2026-11-26T12:01:00.000Z" },
      { entry: { type: "text", text: "alpha secret" }, pinnedAt: "2026-11-26T12:00:00.000Z" },
    ],
  }, null, 2) + "\n";

  const migrated1 = history.parseStore(v1Raw);
  const migrated2 = history.parseStore(v1Raw);
  assert.equal(migrated1.status, "ok");
  assert.equal(migrated1.migrated, true);
  assert.deepEqual(migrated1, migrated2);
  assert.deepEqual(migrated1.store.pinned, ["i1", "i2", "i3", "i4"]);
  assert.deepEqual(migrated1.store.lists, []);
  assert.deepEqual(migrated1.store.items.map((item) => item.id), ["i1", "i2", "i3", "i4"]);
  assert.equal(migrated1.store.items[0].name, "Photo");
  assert.equal(migrated1.store.items[0].savedAt, "2026-11-26T12:03:00.000Z");
  assert.equal(migrated1.store.items[1].sourcePath, imageSource);
  assert.equal(migrated1.store.items[1].entry.capturedAt, "2026-11-26 10:00");
  assert.equal(migrated1.store.items[2].entry.color, "#7AA2F7");
  assert.equal(migrated1.store.items[3].name, "");
  assert.equal(migrated1.store.items[3].sourcePath, undefined);
  assert.equal(history.validateStore(Object.assign({ version: 2 }, migrated1.store)).status, "ok");
  // The v1 rules still accept the document the migration starts from.
  const v1Pins = history.parsePins(v1Raw);
  assert.equal(v1Pins.status, "ok");
  assert.deepEqual(v1Pins.pins.map((pin) => pin.pinnedAt), migrated1.store.items.map((item) => item.savedAt));
  // A migrated store is written as version 2 and reads back unchanged, no longer migrated.
  const migratedText = history.serializeStore(migrated1.store);
  assert.equal(migratedText.status, "ok");
  assert.equal(JSON.parse(migratedText.text).version, 2);
  assert.equal(JSON.parse(migratedText.text).items[1].sourcePath, imageSource);
  assert.deepEqual(history.parseStore(migratedText.text), { status: "ok", store: migrated1.store, migrated: false });

  // Empty v1 file migrates cleanly to emptyStore with migrated: true.
  assert.deepEqual(history.parseStore('{"version":1,"pins":[]}'), {
    status: "ok",
    store: history.emptyStore(),
    migrated: true,
  });

  // Oversized v1 documents fail with status "oversized", migrated: false, empty store.
  assert.deepEqual(history.parseStore(JSON.stringify({
    version: 1,
    pins: fullV1Pins.concat({ entry: "extra", pinnedAt: savedAt }),
  })), { status: "oversized", store: history.emptyStore(), migrated: false });
}

// validateStore: every invalid rule and every oversized limit.
{
  const baseItem = { id: "i1", entry: { type: "text", text: "ssh prod" }, savedAt };
  const secondItem = { id: "i2", entry: { type: "image", path: imageCopy, mime: "image/png" }, savedAt, sourcePath: imageSource };
  const validDoc = {
    version: 2,
    extraTop: "ignored",
    items: [
      Object.assign({ extraItem: 1 }, baseItem),
      secondItem,
    ],
    pinned: ["i1"],
    lists: [
      { id: "l1", name: "Work", createdAt, items: ["i2", "i1"], extraList: true },
      { id: "constructor", name: "Empty List", createdAt, items: [] },
    ],
  };
  const checkedValid = history.validateStore(validDoc);
  assert.equal(checkedValid.status, "ok");
  assert.deepEqual(Object.keys(checkedValid.store), ["items", "pinned", "lists"]);
  assert.deepEqual(Object.keys(checkedValid.store.items[0]), ["id", "entry", "name", "savedAt"]);
  assert.deepEqual(Object.keys(checkedValid.store.items[1]), ["id", "entry", "name", "savedAt", "sourcePath"]);
  assert.deepEqual(Object.keys(checkedValid.store.lists[0]), ["id", "name", "createdAt", "items"]);

  for (const invalidDoc of [
    null, undefined, "text", 42, [],
    { items: [], pinned: [], lists: [] },
    { version: 1, items: [], pinned: [], lists: [] },
    { version: 3, items: [], pinned: [], lists: [] },
    { version: 2, items: {}, pinned: [], lists: [] },
    { version: 2, items: [], pinned: null, lists: [] },
    { version: 2, items: [], pinned: [], lists: "bad" },
    // Bad item shape / IDs / fields.
    { version: 2, items: [null], pinned: [], lists: [] },
    { version: 2, items: [[]], pinned: [], lists: [] },
    { version: 2, items: [{ id: "i", entry: "ok", savedAt }], pinned: ["i"], lists: [] },
    { version: 2, items: [{ id: "I1", entry: "ok", savedAt }], pinned: ["I1"], lists: [] },
    { version: 2, items: [{ id: "1a", entry: "ok", savedAt }], pinned: ["1a"], lists: [] },
    { version: 2, items: [{ id: "i" + "a".repeat(16), entry: "ok", savedAt }], pinned: ["i" + "a".repeat(16)], lists: [] },
    { version: 2, items: [{ id: "i1", entry: "   ", savedAt }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: { type: "text", text: "", oversized: true, originalLength: 2000000 }, savedAt }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: "ok", name: 99, savedAt }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: "ok", savedAt: "" }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: "ok", savedAt: "bad\ntime" }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: "ok", savedAt, sourcePath: "/tmp/a.png" }], pinned: ["i1"], lists: [] },
    { version: 2, items: [{ id: "i1", entry: { type: "image", path: imageCopy, mime: "image/png" }, savedAt, sourcePath: "rel.png" }], pinned: ["i1"], lists: [] },
    // Duplicate item IDs & item/list ID collision.
    { version: 2, items: [baseItem, { id: "i1", entry: "other", savedAt }], pinned: ["i1"], lists: [] },
    { version: 2, items: [baseItem], pinned: ["i1"], lists: [{ id: "i1", name: "Work", createdAt, items: [] }] },
    // Duplicate match keys across items (text, image sourcePath, image sha256, copied file path).
    { version: 2, items: [baseItem, { id: "i2", entry: "ssh prod", savedAt }], pinned: ["i1", "i2"], lists: [] },
    {
      version: 2,
      items: [
        secondItem,
        { id: "i3", entry: { type: "image", path: imageSource, mime: "image/png" }, savedAt },
      ],
      pinned: ["i2", "i3"],
      lists: [],
    },
    {
      version: 2,
      items: [
        secondItem,
        { id: "i3", entry: { type: "image", path: "/other/" + imageHash + ".png", mime: "image/png" }, savedAt },
      ],
      pinned: ["i2", "i3"],
      lists: [],
    },
    {
      version: 2,
      items: [
        { id: "i1", entry: fileUriText, savedAt },
        { id: "i2", entry: fileUriText + "\n", savedAt },
      ],
      pinned: ["i1", "i2"],
      lists: [],
    },
    // Bad / missing / repeated IDs in pinned or list.items.
    { version: 2, items: [baseItem], pinned: ["i1", "missing"], lists: [] },
    { version: 2, items: [baseItem], pinned: [123], lists: [] },
    { version: 2, items: [baseItem], pinned: ["i1", "i1"], lists: [] },
    { version: 2, items: [baseItem], pinned: ["i1"], lists: [{ id: "l1", name: "Work", createdAt, items: ["missing"] }] },
    { version: 2, items: [baseItem], pinned: ["i1"], lists: [{ id: "l1", name: "Work", createdAt, items: ["i1", "i1"] }] },
    // Unreferenced item.
    { version: 2, items: [baseItem], pinned: [], lists: [{ id: "l1", name: "Work", createdAt, items: [] }] },
    // Bad list shape & stored list-name rules (must already equal normalized form and be valid).
    { version: 2, items: [], pinned: [], lists: [null] },
    { version: 2, items: [], pinned: [], lists: [[]] },
    { version: 2, items: [], pinned: [], lists: [{ id: "L1", name: "Work", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work", createdAt: "", items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work", createdAt, items: "bad" }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: 12, createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: " Work", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work ", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work\nItems", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work\tItems", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Work\u0000", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "x".repeat(41), createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "Clipboard", createdAt, items: [] }] },
    { version: 2, items: [], pinned: [], lists: [{ id: "l1", name: "CLIPBOARD", createdAt, items: [] }] },
    {
      version: 2,
      items: [],
      pinned: [],
      lists: [
        { id: "l1", name: "Work", createdAt, items: [] },
        { id: "l2", name: "work", createdAt, items: [] },
      ],
    },
    {
      version: 2,
      items: [],
      pinned: [],
      lists: [
        { id: "l1", name: "Work", createdAt, items: [] },
        { id: "l1", name: "Other", createdAt, items: [] },
      ],
    },
  ]) {
    const res = history.validateStore(invalidDoc);
    assert.deepEqual(res, { status: "invalid", store: history.emptyStore() }, JSON.stringify(invalidDoc));
  }

  // Oversized limits: >50 pins, >100 lists, >100 items in a list, >1000 saved items, >1 MiB entry, >4 MiB aggregate text.
  const makeItems = (count) => Array.from({ length: count }, (_, i) => ({
    id: "i" + (i + 1),
    entry: { type: "text", text: "item " + i },
    savedAt,
  }));
  const items51 = makeItems(51);
  assert.equal(history.validateStore({
    version: 2,
    items: items51,
    pinned: items51.map((it) => it.id),
    lists: [],
  }).status, "oversized");

  assert.equal(history.validateStore({
    version: 2,
    items: [],
    pinned: [],
    lists: Array.from({ length: history.maxLists + 1 }, (_, i) => ({ id: "l" + (i + 1), name: "List " + i, createdAt, items: [] })),
  }).status, "oversized");

  const items101 = makeItems(101);
  assert.equal(history.validateStore({
    version: 2,
    items: items101,
    pinned: [],
    lists: [{ id: "l1", name: "Big", createdAt, items: items101.map((it) => it.id) }],
  }).status, "oversized");

  // Every saved item must be referenced, so the full pool is spread over lists of maxListItems.
  const inLists = (items) => Array.from({ length: Math.ceil(items.length / history.maxListItems) }, (_, l) => ({
    id: "l" + (l + 1), name: "Part " + (l + 1), createdAt,
    items: items.slice(l * history.maxListItems, (l + 1) * history.maxListItems).map((it) => it.id),
  }));
  const itemsFull = makeItems(history.maxSavedItems);
  assert.equal(history.validateStore({
    version: 2,
    items: itemsFull,
    pinned: [],
    lists: inLists(itemsFull),
  }).status, "ok");

  const itemsOver = makeItems(history.maxSavedItems + 1);
  assert.equal(history.validateStore({
    version: 2,
    items: itemsOver,
    pinned: [],
    lists: inLists(itemsOver),
  }).status, "oversized");

  assert.equal(history.validateStore({
    version: 2,
    items: [{ id: "i1", entry: "x".repeat(history.maxEntryTextLength + 1), savedAt }],
    pinned: ["i1"],
    lists: [],
  }).status, "oversized");

  // Aggregate text limit spans ALL items (pinned + list-only).
  const bigChunk = "q".repeat(history.maxEntryTextLength - 1);
  const fourChunks = Array.from({ length: 4 }, (_, i) => ({ id: "i" + (i + 1), entry: bigChunk + i, savedAt }));
  assert.equal(history.validateStore({
    version: 2,
    items: fourChunks,
    pinned: ["i1", "i2"],
    lists: [{ id: "l1", name: "Chunks", createdAt, items: ["i3", "i4"] }],
  }).status, "ok");
  assert.equal(history.validateStore({
    version: 2,
    items: fourChunks.concat({ id: "i5", entry: "overflows aggregate", savedAt }),
    pinned: ["i1", "i2"],
    lists: [{ id: "l1", name: "Chunks", createdAt, items: ["i3", "i4", "i5"] }],
  }).status, "oversized");

  // parseStore raw byte limit and unknown versions.
  assert.deepEqual(history.parseStore(" ".repeat(history.maxPinsFileBytes) + "{}"),
    { status: "oversized", store: history.emptyStore(), migrated: false });
  assert.deepEqual(history.parseStore('{"version":3,"items":[],"pinned":[],"lists":[]}'),
    { status: "invalid", store: history.emptyStore(), migrated: false });
}

// serializeStore: key ordering, round-trip through parseStore, dropping unreferenced items, and byte limit.
{
  let s = store;
  s = history.createList(s, "DevOps", { createdAt, id: "ldev" }).store;
  s = history.addItemToList(s, "ldev", "ia1").store;
  const withOrphan = {
    items: s.items.concat([{ id: "iorphan", entry: { type: "text", text: "unreferenced" }, name: "", savedAt }]),
    pinned: s.pinned,
    lists: s.lists,
  };
  deepFreeze(withOrphan);

  const serializedStore = history.serializeStore(withOrphan);
  assert.equal(serializedStore.status, "ok");
  assert.equal(serializedStore.text.endsWith("}\n"), true);
  assert.equal(serializedStore.text.endsWith("}\n\n"), false);
  assert.equal(serializedStore.store.items.some((it) => it.id === "iorphan"), false);

  const parsedJson = JSON.parse(serializedStore.text);
  assert.deepEqual(Object.keys(parsedJson), ["version", "items", "pinned", "lists"]);
  assert.equal(parsedJson.version, 2);
  // Named item includes "name"; unnamed item omits "name"; image item includes "sourcePath".
  assert.deepEqual(Object.keys(parsedJson.items[0]), ["id", "entry", "name", "savedAt"]);
  assert.deepEqual(Object.keys(parsedJson.items[1]), ["id", "entry", "savedAt", "sourcePath"]);
  assert.deepEqual(parsedJson.items[1], {
    id: "ib2",
    entry: { type: "image", path: imageCopy, mime: "image/png", capturedAt: "2026-11-26 10:00" },
    savedAt,
    sourcePath: imageSource,
  });
  assert.deepEqual(Object.keys(parsedJson.items[2]), ["id", "entry", "savedAt"]);
  assert.deepEqual(parsedJson.items[2], {
    id: "ia1",
    entry: { type: "text", text: "alpha secret" },
    savedAt,
  });
  assert.deepEqual(Object.keys(parsedJson.lists[0]), ["id", "name", "createdAt", "items"]);

  const reparsed = history.parseStore(serializedStore.text);
  assert.equal(reparsed.status, "ok");
  assert.equal(reparsed.migrated, false);
  assert.deepEqual(reparsed.store, serializedStore.store);

  // Corrupt store or UTF-8 byte overflow returns the ORIGINAL store unchanged.
  const badStore = deepFreeze({ items: [{ id: "i1", entry: "ok", savedAt: "" }], pinned: ["i1"], lists: [] });
  const badSerialized = history.serializeStore(badStore);
  assert.equal(badSerialized.status, "invalid");
  assert.equal(badSerialized.text, "");
  assert.equal(badSerialized.store, badStore);

  // Multi-byte UTF-8 characters can stay under maxAggregateTextLength (code units) while exceeding maxPinsFileBytes (bytes).
  const multibyteStore = deepFreeze({
    items: [
      { id: "i1", entry: { type: "text", text: "é".repeat(history.maxEntryTextLength), color: "" }, name: "", savedAt },
      { id: "i2", entry: { type: "text", text: "à".repeat(history.maxEntryTextLength), color: "" }, name: "", savedAt },
      { id: "i3", entry: { type: "text", text: "ü".repeat(200000), color: "" }, name: "", savedAt },
    ],
    pinned: ["i1", "i2", "i3"],
    lists: [],
  });
  const multibyteSerialized = history.serializeStore(multibyteStore);
  assert.equal(multibyteSerialized.status, "oversized");
  assert.equal(multibyteSerialized.text, "");
  assert.equal(multibyteSerialized.store, multibyteStore);
}

// Lists, shared items, rename, unpin, membership helpers, listDeletionCounts, image reference tracking, and limits.
{
  let s = deepFreeze(store); // pinned: ["ic3", "ib2", "ia1"]

  // Rename changes only the shared item name; empty restores default title; payload reference is preserved.
  const renamedResult = history.renameItem(s, "ia1", "  Work\tlogin ");
  assert.equal(renamedResult.status, "ok");
  const renamedPins = history.storePins(renamedResult.store);
  assert.equal(renamedPins[2].name, "Work login");
  assert.deepEqual(renamedPins[2].entry, pinList[2].entry);
  assert.equal(pinList[2].name, "");
  const clearedName = history.renameItem(renamedResult.store, "ia1", " \n ");
  assert.equal(clearedName.status, "ok");
  assert.equal(history.storePins(clearedName.store)[2].name, "");
  assert.deepEqual(history.renameItem(s, "missing", "x"), { status: "missing", store: s });

  // Create lists in creation order (new lists go LAST).
  let workRes = history.createList(renamedResult.store, "  Work ", { createdAt, id: "lwork" });
  assert.equal(workRes.status, "ok");
  let sshRes = history.createList(workRes.store, "SSH\nKeys", { createdAt, id: "lssh" });
  assert.equal(sshRes.status, "ok");
  let cur = deepFreeze(sshRes.store);
  assert.deepEqual(cur.lists.map((l) => [l.id, l.name]), [["lwork", "Work"], ["lssh", "SSH Keys"]]);

  // createList failure statuses return original store unchanged.
  assert.deepEqual(history.createList(cur, "   ", { createdAt }), { status: "name-empty", store: cur, listId: "" });
  assert.deepEqual(history.createList(cur, "z".repeat(41), { createdAt }), { status: "name-too-long", store: cur, listId: "" });
  assert.deepEqual(history.createList(cur, "clipboard", { createdAt }), { status: "name-reserved", store: cur, listId: "" });
  assert.deepEqual(history.createList(cur, "work", { createdAt }), { status: "name-taken", store: cur, listId: "" });
  assert.deepEqual(history.createList(cur, "Valid", {}), { status: "invalid", store: cur, listId: "" });

  // renameList statuses, including case-only rename on the same list.
  const caseRenamed = history.renameList(cur, "lwork", "work");
  assert.equal(caseRenamed.status, "ok");
  assert.equal(caseRenamed.store.lists[0].name, "work");
  assert.deepEqual(history.renameList(cur, "lmissing", "New"), { status: "missing", store: cur });
  assert.deepEqual(history.renameList(cur, "lwork", ""), { status: "name-empty", store: cur });
  assert.deepEqual(history.renameList(cur, "lwork", "z".repeat(41)), { status: "name-too-long", store: cur });
  assert.deepEqual(history.renameList(cur, "lwork", "CLIPBOARD"), { status: "name-reserved", store: cur });
  assert.deepEqual(history.renameList(cur, "lwork", "ssh keys"), { status: "name-taken", store: cur });

  // Adding items & entries to lists (newest first; reusing existing saved items).
  let step = history.addItemToList(cur, "lwork", "ib2"); // pinned image ib2 is now ALSO in Work
  assert.equal(step.status, "ok");
  cur = step.store;
  step = history.addEntryToList(cur, "lwork", "alpha secret", { savedAt }); // reuses ia1!
  assert.equal(step.status, "ok");
  assert.equal(step.itemId, "ia1");
  assert.equal(step.store.items.length, 3); // no duplicate item created
  cur = step.store;
  step = history.addEntryToList(cur, "lwork", { type: "image", path: secondImageCopy, mime: "image/png" },
    { savedAt, id: "iimg2" });
  assert.equal(step.status, "ok");
  assert.equal(step.itemId, "iimg2");
  cur = step.store;
  step = history.addEntryToList(cur, "lwork", { type: "image", path: thirdImageCopy, mime: "image/png" },
    { savedAt, id: "iimg3" });
  assert.equal(step.status, "ok");
  cur = step.store;
  // Share iimg2 with lssh as well, plus an lssh-only text item.
  cur = history.addItemToList(cur, "lssh", "iimg2").store;
  cur = history.addEntryToList(cur, "lssh", "ssh deploy@prod", { savedAt, id: "issh1" }).store;
  deepFreeze(cur);

  // Newest first inside each list; itemListIds in list creation order.
  assert.deepEqual(history.listItems(cur, "lwork").map((it) => it.id), ["iimg3", "iimg2", "ia1", "ib2"]);
  assert.deepEqual(history.listItems(cur, "lssh").map((it) => it.id), ["issh1", "iimg2"]);
  assert.deepEqual(history.listItems(cur, "missing"), []);
  assert.deepEqual(history.itemListIds(cur, "iimg2"), ["lwork", "lssh"]);
  assert.deepEqual(history.itemListIds(cur, "ic3"), []);
  assert.deepEqual(history.itemListIds(cur, "missing"), []);

  // Shared item name updates across pins and all lists simultaneously.
  const sharedRename = history.renameItem(cur, "ia1", "Shared Secret");
  assert.equal(history.storePins(sharedRename.store)[2].name, "Shared Secret");
  assert.equal(history.listItems(sharedRename.store, "lwork")[2].name, "Shared Secret");

  // Duplicate and missing errors on addEntryToList / addItemToList / removeFromList / pinItem / unpinItem.
  assert.deepEqual(history.addEntryToList(cur, "lwork", "alpha secret", { savedAt }),
    { status: "duplicate", store: cur, itemId: "" });
  assert.deepEqual(history.addEntryToList(cur, "missing", "new", { savedAt }),
    { status: "missing", store: cur, itemId: "" });
  assert.deepEqual(history.addEntryToList(cur, "lwork", "   ", { savedAt }),
    { status: "invalid", store: cur, itemId: "" });
  assert.deepEqual(history.addEntryToList(cur, "lwork", "x".repeat(history.maxEntryTextLength + 1), { savedAt }),
    { status: "oversized", store: cur, itemId: "" });
  assert.deepEqual(history.addItemToList(cur, "lwork", "ia1"), { status: "duplicate", store: cur });
  assert.deepEqual(history.addItemToList(cur, "missing", "ia1"), { status: "missing", store: cur });
  assert.deepEqual(history.addItemToList(cur, "lwork", "missing"), { status: "missing", store: cur });
  assert.deepEqual(history.removeFromList(cur, "missing", "ia1"), { status: "missing", store: cur });
  assert.deepEqual(history.removeFromList(cur, "lwork", "ic3"), { status: "missing", store: cur });
  assert.deepEqual(history.pinItem(cur, "missing"), { status: "missing", store: cur });
  assert.deepEqual(history.pinItem(cur, "ia1"), { status: "duplicate", store: cur });
  assert.deepEqual(history.unpinItem(cur, "issh1"), { status: "missing", store: cur });
  assert.deepEqual(history.unpinItem(cur, "missing"), { status: "missing", store: cur });

  // pinItem and pinEntry reuse an existing list item without creating a duplicate item.
  const pinnedFromList = history.pinItem(cur, "issh1");
  assert.equal(pinnedFromList.status, "ok");
  assert.equal(pinnedFromList.store.pinned[0], "issh1");
  assert.equal(pinnedFromList.store.items.length, cur.items.length);
  const pinnedEntryFromList = history.pinEntry(cur, "ssh deploy@prod", { savedAt });
  assert.equal(pinnedEntryFromList.status, "ok");
  assert.equal(pinnedEntryFromList.itemId, "issh1");
  assert.equal(pinnedEntryFromList.store.items.length, cur.items.length);

  // Image reference tracking across pins and lists:
  // ib2 is both pinned and in lwork -> unpinning ib2 keeps the item AND its private image!
  assert.equal(history.pinImagePath(pinList[1]), imageCopy);
  assert.equal(history.pinImagePath(pinList[0]), "");
  assert.equal(history.storeImageReferenced(cur, imageCopy), true);
  assert.equal(history.storeImageReferenced(cur, secondImageCopy), true);
  assert.equal(history.storeImageReferenced(cur, thirdImageCopy), true);
  assert.equal(history.storeImageReferenced(cur, ""), false);

  const afterUnpinShared = history.unpinItem(cur, "ib2");
  assert.equal(afterUnpinShared.status, "ok");
  assert.equal(afterUnpinShared.store.pinned.includes("ib2"), false);
  assert.equal(afterUnpinShared.store.items.some((it) => it.id === "ib2"), true);
  assert.equal(history.storeImageReferenced(afterUnpinShared.store, imageCopy), true);
  assert.deepEqual(history.releasedImagePaths(cur, afterUnpinShared.store), []);

  // Removing ib2 from lwork now leaves it unreferenced -> item dropped and image released!
  const afterRemoveLastRef = history.removeFromList(afterUnpinShared.store, "lwork", "ib2");
  assert.equal(afterRemoveLastRef.status, "ok");
  assert.equal(afterRemoveLastRef.store.items.some((it) => it.id === "ib2"), false);
  assert.equal(history.storeImageReferenced(afterRemoveLastRef.store, imageCopy), false);
  assert.deepEqual(history.releasedImagePaths(afterUnpinShared.store, afterRemoveLastRef.store), [imageCopy]);

  // Unpinning an image NOT in any list drops it immediately and releases its image.
  const onlyPinnedImg = history.pinEntry(history.emptyStore(),
    { type: "image", path: imageCopy, mime: "image/png" }, { savedAt, id: "ionly" }).store;
  const unpinnedOnly = history.unpinItem(onlyPinnedImg, "ionly").store;
  assert.equal(unpinnedOnly.items.length, 0);
  assert.deepEqual(history.releasedImagePaths(onlyPinnedImg, unpinnedOnly), [imageCopy]);

  // listDeletionCounts & deleteList:
  // In cur, lwork has 4 items: iimg3 (exclusive -> dropped), iimg2 (in lssh -> kept), ia1 (pinned -> kept), ib2 (pinned -> kept).
  assert.deepEqual(history.listDeletionCounts(cur, "lwork"), { total: 4, dropped: 1, kept: 3 });
  assert.deepEqual(history.listDeletionCounts(cur, "lssh"), { total: 2, dropped: 1, kept: 1 });
  assert.deepEqual(history.listDeletionCounts(cur, "missing"), { total: 0, dropped: 0, kept: 0 });

  // After unpinning ib2 (afterUnpinShared.store), lwork has 4 items: iimg3 and ib2 are exclusive (dropped: 2), iimg2 and ia1 are kept (kept: 2).
  assert.deepEqual(history.listDeletionCounts(afterUnpinShared.store, "lwork"), { total: 4, dropped: 2, kept: 2 });
  const deletedWork = history.deleteList(afterUnpinShared.store, "lwork");
  assert.equal(deletedWork.status, "ok");
  assert.equal(deletedWork.store.lists.length, 1);
  assert.equal(deletedWork.store.lists[0].id, "lssh");
  assert.deepEqual(deletedWork.store.items.map((it) => it.id).sort(), ["ia1", "ic3", "iimg2", "issh1"]);
  // Only thirdImageCopy (iimg3) and imageCopy (ib2) were released; secondImageCopy (iimg2 in lssh) stays!
  assert.deepEqual(history.releasedImagePaths(afterUnpinShared.store, deletedWork.store).sort(),
    [imageCopy, thirdImageCopy].sort());
  assert.equal(history.storeImageReferenced(deletedWork.store, secondImageCopy), true);
  assert.deepEqual(history.deleteList(cur, "missing"), { status: "missing", store: cur });
}

// Capacity limits on lists (100), list items (100), saved items (1000), and aggregate text across operations.
{
  let fullLists = history.emptyStore();
  for (let i = 0; i < history.maxLists; i++) {
    const res = history.createList(fullLists, "List " + i, { createdAt, id: "l" + i });
    assert.equal(res.status, "ok");
    fullLists = res.store;
  }
  deepFreeze(fullLists);
  assert.deepEqual(history.createList(fullLists, "One too many", { createdAt }),
    { status: "lists-full", store: fullLists, listId: "" });
  assert.equal(history.createList(fullLists, "list 0", { createdAt }).status, "name-taken");

  // Fill buckets lb0, lb1, … to maxListItems each until the store holds maxSavedItems.
  const buckets = history.maxSavedItems / history.maxListItems;
  assert.ok(Number.isInteger(buckets) && buckets < history.maxLists);
  let capped = history.emptyStore();
  for (let l = 0; l < buckets; l++) {
    capped = history.createList(capped, "Bucket " + l, { createdAt, id: "lb" + l }).store;
    for (let i = 0; i < history.maxListItems; i++) {
      const idx = l * history.maxListItems + i;
      const res = history.addEntryToList(capped, "lb" + l, "entry-" + idx, { savedAt, id: "it" + idx });
      assert.equal(res.status, "ok");
      capped = res.store;
    }
  }
  capped = history.createList(capped, "Empty bucket", { createdAt, id: "lbx" }).store;
  deepFreeze(capped);
  assert.equal(capped.items.length, history.maxSavedItems);

  // lb0 has 100 items: adding a new or existing item to lb0 fails with "list-full", while duplicate in lb0 returns "duplicate".
  assert.deepEqual(history.addEntryToList(capped, "lb0", "brand-new", { savedAt }),
    { status: "list-full", store: capped, itemId: "" });
  assert.deepEqual(history.addItemToList(capped, "lb0", "it150"),
    { status: "list-full", store: capped });
  assert.deepEqual(history.addEntryToList(capped, "lb0", "entry-0", { savedAt }),
    { status: "duplicate", store: capped, itemId: "" });

  // lbx is empty, but the store is full: a new entry fails with "items-full", BOTH in addEntryToList and pinEntry!
  assert.deepEqual(history.addEntryToList(capped, "lbx", "brand-new-extra", { savedAt }),
    { status: "items-full", store: capped, itemId: "" });
  assert.deepEqual(history.pinEntry(capped, "brand-new-extra", { savedAt }),
    { status: "items-full", store: capped, itemId: "" });

  // Reusing an existing item in lbx or as a pin succeeds ("ok") because no new item is created!
  assert.equal(history.addEntryToList(capped, "lbx", "entry-5", { savedAt }).status, "ok");
  assert.equal(history.addItemToList(capped, "lbx", "it5").status, "ok");
  assert.equal(history.pinEntry(capped, "entry-5", { savedAt }).status, "ok");
  assert.equal(history.pinItem(capped, "it5").status, "ok");

  // Aggregate text overflow in pinEntry and addEntryToList returns "oversized" and original store.
  const big = "m".repeat(history.maxEntryTextLength - 1);
  let nearMax = history.createList(history.emptyStore(), "Big", { createdAt, id: "lbig" }).store;
  for (let i = 0; i < 4; i++) {
    nearMax = history.addEntryToList(nearMax, "lbig", big + i, { savedAt, id: "ibig" + i }).store;
  }
  deepFreeze(nearMax);
  assert.deepEqual(history.pinEntry(nearMax, "overflow text", { savedAt }),
    { status: "oversized", store: nearMax, itemId: "" });
  assert.deepEqual(history.addEntryToList(nearMax, "lbig", "overflow text", { savedAt }),
    { status: "oversized", store: nearMax, itemId: "" });

  // Invalid store input to every operation returns non-"ok" and the exact original input reference.
  const invalidStoreInput = deepFreeze({ items: [null], pinned: [], lists: [] });
  assert.equal(history.pinEntry(invalidStoreInput, "x", { savedAt }).store, invalidStoreInput);
  assert.equal(history.pinItem(invalidStoreInput, "i1").store, invalidStoreInput);
  assert.equal(history.unpinItem(invalidStoreInput, "i1").store, invalidStoreInput);
  assert.equal(history.renameItem(invalidStoreInput, "i1", "n").store, invalidStoreInput);
  assert.equal(history.createList(invalidStoreInput, "Work", { createdAt }).store, invalidStoreInput);
  assert.equal(history.renameList(invalidStoreInput, "l1", "Work").store, invalidStoreInput);
  assert.equal(history.deleteList(invalidStoreInput, "l1").store, invalidStoreInput);
  assert.equal(history.addEntryToList(invalidStoreInput, "l1", "x", { savedAt }).store, invalidStoreInput);
  assert.equal(history.addItemToList(invalidStoreInput, "l1", "i1").store, invalidStoreInput);
  assert.equal(history.removeFromList(invalidStoreInput, "l1", "i1").store, invalidStoreInput);
}

// Display: matching pins first, hidden history duplicates, names searchable, counts complete.
const renamedStorePins = history.storePins(history.renameItem(store, "ia1", "Work login").store);
const pinHistory = parsedEntries([
  "beta",
  "alpha secret",
  { type: "image", path: imageSource, mime: "image/png" },
  fileUriText,
  "#ff0000",
  "https://example.com/page",
]);
const preparedPinHistory = history.prepareRows(pinHistory);
const preparedPinList = history.preparePins(renamedStorePins);
const hiddenKeys = history.pinnedKeySet(renamedStorePins);
assert.ok(preparedPinHistory.every((row) => row.stored === false && row.itemId === "" && row.pinned === false));
assert.deepEqual(
  preparedPinList.map((row) => [row.stored, row.pinned, row.itemId, row.index]),
  [[true, true, "ic3", -1], [true, true, "ib2", -1], [true, true, "ia1", -1]],
);
assert.equal(preparedPinList[0].previewText, "photo one.png");
assert.equal(preparedPinList[0].previewImage, fileSource);
assert.equal(preparedPinList[0].path, fileSource);
assert.equal(preparedPinList[0].entryType, "file");
assert.equal(preparedPinList[1].previewImage, imageCopy);
assert.equal(preparedPinList[2].name, "Work login");
let sections = history.displaySections(preparedPinList, preparedPinHistory, "", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.itemId), ["ic3", "ib2", "ia1"]);
assert.deepEqual(sections.recent.map((row) => row.index), [0, 4, 5]);
assert.equal(sections.recentCount, 3);
assert.equal(sections.total, 6);
sections = history.displaySections(preparedPinList, preparedPinHistory, "work LOGIN", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.itemId), ["ia1"]);
assert.equal(sections.total, 1);
sections = history.displaySections(preparedPinList, preparedPinHistory, "secret", 60, "all", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.itemId), ["ia1"]);
assert.deepEqual(sections.recent, []);
sections = history.displaySections(preparedPinList, preparedPinHistory, "photo", 60, "images", hiddenKeys);
assert.deepEqual(sections.pinned.map((row) => row.itemId), ["ic3"]);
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
const withoutCopies = history.removePinnedFromHistory(pinHistory.concat([{ type: "bogus" }]), renamedStorePins[1]);
assert.equal(withoutCopies.length, pinHistory.length);
assert.ok(withoutCopies.every((entry) => entry.path !== imageSource));
assert.equal(history.removePinnedFromHistory(pinHistory, renamedStorePins[0]).length, pinHistory.length - 1);
assert.equal(history.removePinnedFromHistory(pinHistory, renamedStorePins[2])[1].type, "image");

// Only an entry whose every non-empty line is one file:// URI is a copied file.
// Prose containing a file:// line is ordinary text: it neither hides nor deletes
// the copied file's history entry, nor collides with it in the saved-item store.
const copiedFile = "file:///tmp/report%20final.png";
const proseWithFile = "Attach this:\n" + copiedFile + "\nthanks";
const otherProse = "See\n" + copiedFile;
assert.deepEqual(history.entryMatchKeys({ type: "text", text: copiedFile + "\n" }),
  ["text:" + copiedFile + "\n", "file:/tmp/report final.png"]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: proseWithFile }), ["text:" + proseWithFile]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: copiedFile + "\nfile:///tmp/b.png" }),
  ["text:" + copiedFile + "\nfile:///tmp/b.png"]);
assert.deepEqual(history.entryMatchKeys({ type: "text", text: "  \n" + copiedFile + "\r\n\n" }).length, 2);
let proseStore = history.pinEntry(history.emptyStore(), proseWithFile, { savedAt }).store;
assert.equal(history.pinEntry(proseStore, otherProse, { savedAt }).status, "ok");
assert.equal(history.pinEntry(proseStore, copiedFile, { savedAt }).status, "ok");
proseStore = history.pinEntry(proseStore, otherProse, { savedAt }).store;
proseStore = history.pinEntry(proseStore, copiedFile, { savedAt }).store;
assert.equal(history.validateStore(Object.assign({ version: 2 }, proseStore)).status, "ok");
assert.equal(history.parseStore(history.serializeStore(proseStore).text).status, "ok");
const proseList = history.storePins(proseStore);
const proseHistory = parsedEntries([copiedFile, proseWithFile, "unrelated"]);
assert.deepEqual(history.removePinnedFromHistory(proseHistory, proseList[2]).map((entry) => entry.text),
  [copiedFile, "unrelated"]);
const proseOnlyKeys = history.pinnedKeySet([proseList[2]]);
assert.deepEqual(history.displayRows(history.prepareRows(proseHistory), "", 60, "all", proseOnlyKeys).map((row) => row.index),
  [0, 2]);
assert.equal(history.findPinIndex(proseList, copiedFile + "\n"), 0);
assert.equal(history.findSavedItem(proseStore, copiedFile + "\n"), proseList[0].id);

assert.equal(history.clearHistoryMessage(0), "Delete entire clipboard history?");
assert.equal(history.clearHistoryMessage(1), "Delete clipboard history? 1 pinned entry is kept.");
assert.equal(history.clearHistoryMessage(3), "Delete clipboard history? 3 pinned entries are kept.");

// Slice 2 helpers: tabCountLabel, listEmptyText, findList, findSavedItemById, prepareListRows.
assert.equal(history.tabCountLabel(17, 17), "17");
assert.equal(history.tabCountLabel(60, 85), "60 OF 85");
assert.equal(history.tabCountLabel(0, 0), "0");
assert.equal(history.tabCountLabel(1, 1), "1");
assert.equal(history.tabCountLabel(90, 85), "85");
assert.equal(history.tabCountLabel(-2, -5), "0");
assert.equal(history.tabCountLabel(NaN, undefined), "0");

// listEmptyText: empty list beats query/filter; query beats filter; all four type filters.
assert.deepEqual(history.listEmptyText("Work", "", "all", 0), {
  title: "Work is empty",
  detail: "Press Ctrl+L on any entry to save it here",
});
assert.deepEqual(history.listEmptyText("Work", "foo", "colors", 0), {
  title: "Work is empty",
  detail: "Press Ctrl+L on any entry to save it here",
});
assert.deepEqual(history.listEmptyText("Work", "foo", "all", 4), {
  title: "No matches for “foo” in Work",
  detail: "",
});
assert.deepEqual(history.listEmptyText("Work", "foo", "colors", 4), {
  title: "No matches for “foo” in Work",
  detail: "",
});
for (const [filter, expected] of [
  ["text", "No text in Work"],
  ["links", "No links in Work"],
  ["images", "No images in Work"],
  ["colors", "No colors in Work"],
]) {
  assert.deepEqual(history.listEmptyText("Work", "", filter, 4), { title: expected, detail: "" }, filter);
  assert.deepEqual(history.listEmptyText("Work", "   ", filter, 4), { title: expected, detail: "" }, filter + " whitespace");
}
assert.deepEqual(history.listEmptyText("Work", "", "all", 4), { title: "No entries in Work", detail: "" });

{
  // Legacy v1 pin objects without .id still prepare cleanly with stored: true, itemId: "".
  const v1Prepared = history.preparePins([{ entry: { type: "text", text: "legacy pin" }, name: "Legacy", pinnedAt: savedAt }]);
  assert.equal(v1Prepared.length, 1);
  assert.deepEqual([v1Prepared[0].stored, v1Prepared[0].pinned, v1Prepared[0].itemId], [true, true, ""]);

  let viewStore = history.renameItem(store, "ia1", "Staging SSH").store; // pinned: ["ic3", "ib2", "ia1"]
  viewStore = history.createList(viewStore, "Work", { createdAt, id: "lwork" }).store;
  viewStore = history.createList(viewStore, "Empty", { createdAt, id: "lempty" }).store;
  // Add to Work in order: ia1 (pinned text), then unpinned named link, then unpinned color, then ib2 (pinned image).
  // Because addEntryToList/addItemToList prepend newest first, Work.items will be: ["ib2", "icolor", "ilink", "ia1"].
  viewStore = history.addItemToList(viewStore, "lwork", "ia1").store;
  viewStore = history.addEntryToList(viewStore, "lwork", "https://docs.example.com/guide",
    { savedAt, name: "Docs Portal", id: "ilink" }).store;
  viewStore = history.addEntryToList(viewStore, "lwork", "#7aa2f7", { savedAt, id: "icolor" }).store;
  viewStore = history.addItemToList(viewStore, "lwork", "ib2").store;
  deepFreeze(viewStore);

  assert.equal(history.findList(viewStore, "lwork").name, "Work");
  assert.equal(history.findList(viewStore, "lempty").name, "Empty");
  for (const missing of ["", "missing", "__proto__", "constructor", null]) {
    assert.equal(history.findList(viewStore, missing), null, String(missing));
    assert.equal(history.findSavedItemById(viewStore, missing), null, String(missing));
    assert.deepEqual(history.prepareListRows(viewStore, missing), [], String(missing));
  }
  assert.equal(history.findList(null, "lwork"), null);
  assert.equal(history.findSavedItemById(null, "ia1"), null);
  assert.deepEqual(history.prepareListRows(null, "lwork"), []);
  assert.equal(history.findSavedItemById(viewStore, "ilink").name, "Docs Portal");
  assert.deepEqual(history.prepareListRows(viewStore, "lempty"), []);

  const workRows = history.prepareListRows(viewStore, "lwork");
  assert.deepEqual(
    workRows.map((r) => [r.itemId, r.stored, r.pinned, r.entryType, r.index]),
    [
      ["ib2", true, true, "image", -1],
      ["icolor", true, false, "color", -1],
      ["ilink", true, false, "link", -1],
      ["ia1", true, true, "text", -1],
    ],
  );
  // Image matchKeys preserve sourcePath; custom names are searchable on both pinned and unpinned list items.
  assert.ok(workRows[0].matchKeys.includes("image:" + imageSource));
  assert.equal(workRows[2].name, "Docs Portal");
  assert.equal(workRows[2].faviconHost, "docs.example.com");
  assert.deepEqual(history.displayRows(workRows, "DOCS portal", history.maxListItems, "all").map((r) => r.itemId), ["ilink"]);
  assert.deepEqual(history.displayRows(workRows, "staging ssh", history.maxListItems, "all").map((r) => r.itemId), ["ia1"]);
  assert.deepEqual(history.displayRows(workRows, "", history.maxListItems, "colors").map((r) => r.itemId), ["icolor"]);
  assert.deepEqual(history.displayRows(workRows, "", history.maxListItems, "links").map((r) => r.itemId), ["ilink"]);
  assert.deepEqual(history.displayRows(workRows, "", history.maxListItems, "images").map((r) => r.itemId), ["ib2"]);
  assert.deepEqual(history.displayRows(workRows, "", history.maxListItems, "text").map((r) => r.itemId), ["ia1"]);

  // A full list (maxListItems) prepares and displays every item, newest first.
  let fullStore = history.createList(history.emptyStore(), "Bulk", { createdAt, id: "lbulk" }).store;
  for (let i = 0; i < history.maxListItems; i++)
    fullStore = history.addEntryToList(fullStore, "lbulk", "bulk note " + i, { savedAt, id: "ib" + i }).store;
  assert.equal(history.addEntryToList(fullStore, "lbulk", "one too many", { savedAt }).status, "list-full");
  const fullRows = history.prepareListRows(fullStore, "lbulk");
  assert.equal(fullRows.length, history.maxListItems);
  assert.deepEqual([fullRows[0].itemId, fullRows[fullRows.length - 1].itemId], ["ib" + (history.maxListItems - 1), "ib0"]);
  assert.equal(history.displayRows(fullRows, "", history.maxListItems, "all").length, history.maxListItems);
}

// listEmptyText and tabCountLabel tolerate missing inputs.
assert.deepEqual(history.listEmptyText(null, undefined, undefined, undefined), { title: " is empty", detail: "Press Ctrl+L on any entry to save it here" });
assert.deepEqual(history.listEmptyText("Work", null, null, 2), { title: "No entries in Work", detail: "" });
assert.equal(history.tabCountLabel(undefined, undefined), "0");

// Slice 3 helpers: listPickerRows, itemListNames, membershipChipLabels, deleteListMessage, listErrorMessage, and create-and-add.
{
  let pickerStore = history.emptyStore();
  assert.deepEqual(history.listPickerRows(pickerStore, "", ""), { rows: [], createName: "" });
  assert.deepEqual(history.listPickerRows(pickerStore, "", "  First\tList\u0007 "), {
    rows: [],
    createName: "First List",
  });
  assert.deepEqual(history.listPickerRows(null, null, null), { rows: [], createName: "" });
  assert.deepEqual(history.listPickerRows(pickerStore, "", 42), { rows: [], createName: "" });

  pickerStore = history.createList(pickerStore, "Work", { createdAt, id: "lwork" }).store;
  pickerStore = history.createList(pickerStore, "SSH Keys", { createdAt, id: "lssh" }).store;
  pickerStore = history.createList(pickerStore, "Design Tokens", { createdAt, id: "ldes" }).store;
  pickerStore = history.addEntryToList(pickerStore, "lwork", "alpha item", { savedAt, id: "ia" }).store;
  pickerStore = history.addEntryToList(pickerStore, "lwork", "beta item", { savedAt, id: "ib" }).store;
  pickerStore = history.addItemToList(pickerStore, "ldes", "ia").store;
  deepFreeze(pickerStore);

  const ids = Object.freeze(["lwork", "lssh", "ldes"]);
  assert.deepEqual(history.movedListOrder(ids, "lssh", -1), ["lssh", "lwork", "ldes"]);
  const moved = history.movedListOrder(ids, "lssh", 1);
  assert.deepEqual(moved, ["lwork", "ldes", "lssh"]);
  for (const [id, delta] of [["lwork", -1], ["ldes", 1], ["", 1], ["missing", -1], ["lssh", 2]])
    assert.deepEqual(history.movedListOrder(ids, id, delta), ids);
  for (const invalid of [null, "ids", [], ids.slice(1), ids.concat("extra"),
    ["lssh", "lssh", "lwork"], ["missing", "lssh", "ldes"], ["lwork", "lssh", ["ldes"]]])
    assert.deepEqual(history.setListOrder(pickerStore, invalid), { status: "invalid", store: pickerStore });
  const ordered = history.setListOrder(pickerStore, moved);
  assert.equal(ordered.status, "ok");
  assert.deepEqual(ordered.store, { ...pickerStore, lists: moved.map(id => history.findList(pickerStore, id)) });
  assert.deepEqual(history.allListsRows(ordered.store, "", 17, "ldes"), [
    { kind: "list", listId: "", label: "Clipboard", count: 17, checked: false },
    { kind: "list", listId: "lwork", label: "Work", count: 2, checked: false },
    { kind: "list", listId: "ldes", label: "Design Tokens", count: 1, checked: true },
    { kind: "list", listId: "lssh", label: "SSH Keys", count: 0, checked: false },
    { kind: "new", label: "New list…" },
  ]);
  const overviewLabels = query => history.allListsRows(pickerStore, query, 0).map(row => row.label);
  assert.deepEqual(overviewLabels(" clbd "), ["Clipboard", "Create “clbd”"]);
  assert.deepEqual(overviewLabels(" SH ky "), ["SSH Keys", "Create “SH ky”"]);
  assert.deepEqual(overviewLabels(" WORK "), ["Work"]);
  assert.deepEqual(history.allListsRows(pickerStore, "wk", 0, "", "lssh").map(row => row.label),
    ["Work", "SSH Keys", "Create “wk”"]);
  assert.deepEqual(history.allListsRows(history.emptyStore(), "", 0), [
    { kind: "list", listId: "", label: "Clipboard", count: 0, checked: true }, { kind: "new", label: "New list…" },
  ]);

  // Creation order, item counts, and checked status.
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", ""), {
    rows: [
      { listId: "lwork", name: "Work", count: 2, checked: true },
      { listId: "lssh", name: "SSH Keys", count: 0, checked: false },
      { listId: "ldes", name: "Design Tokens", count: 1, checked: true },
    ],
    createName: "",
  });
  assert.deepEqual(history.listPickerRows(pickerStore, "", "   \t\r\n\u0000 "), {
    rows: [
      { listId: "lwork", name: "Work", count: 2, checked: false },
      { listId: "lssh", name: "SSH Keys", count: 0, checked: false },
      { listId: "ldes", name: "Design Tokens", count: 1, checked: false },
    ],
    createName: "",
  });

  // Case-insensitive multi-term subsequence matching + createName when not an exact match.
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", "  sh\tky "), {
    rows: [{ listId: "lssh", name: "SSH Keys", count: 0, checked: false }],
    createName: "sh ky",
  });
  assert.deepEqual(history.listPickerRows(pickerStore, "ib", "dsn tkn"), {
    rows: [{ listId: "ldes", name: "Design Tokens", count: 1, checked: false }],
    createName: "dsn tkn",
  });
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", "client ops"), {
    rows: [],
    createName: "client ops",
  });

  // Exact and case-insensitive matches (including normalized whitespace/control chars) suppress createName.
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", "Work"), {
    rows: [{ listId: "lwork", name: "Work", count: 2, checked: true }],
    createName: "",
  });
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", "  wOrK\u0000\n "), {
    rows: [{ listId: "lwork", name: "Work", count: 2, checked: true }],
    createName: "",
  });
  assert.deepEqual(history.listPickerRows(pickerStore, "ia", "ssh\r\nkeys"), {
    rows: [{ listId: "lssh", name: "SSH Keys", count: 0, checked: false }],
    createName: "",
  });

  // Reserved and >40-char names still produce createName; validation happens on activation.
  assert.equal(history.listPickerRows(pickerStore, "", "Clipboard").createName, "Clipboard");
  const over40 = "x".repeat(history.maxListNameLength + 1);
  assert.equal(history.listPickerRows(pickerStore, "", over40).createName, over40);

  // itemListNames (in list creation order) and membershipChipLabels (0, 1, 2, 3, 5).
  assert.deepEqual(history.itemListNames(pickerStore, "ia"), ["Work", "Design Tokens"]);
  assert.deepEqual(history.itemListNames(pickerStore, "ib"), ["Work"]);
  assert.deepEqual(history.itemListNames(pickerStore, "missing"), []);
  assert.deepEqual(history.itemListNames(null, "ia"), []);

  assert.deepEqual(history.membershipChipLabels([]), []);
  assert.deepEqual(history.membershipChipLabels(null), []);
  assert.deepEqual(history.membershipChipLabels(["Work"]), ["Work"]);
  assert.deepEqual(history.membershipChipLabels(["Work", "SSH"]), ["Work", "SSH"]);
  assert.deepEqual(history.membershipChipLabels(["Work", "SSH", "Design"]), ["Work", "+2"]);
  assert.deepEqual(history.membershipChipLabels(["A", "B", "C", "D", "E"]), ["A", "+4"]);

  // deleteListMessage: empty, all dropped (1, 4), all kept (1, 3), mixed (1+1, 1+2, 4+1, 4+2).
  assert.equal(
    history.deleteListMessage("Work", { total: 0, dropped: 0, kept: 0 }),
    "Delete list Work? It is empty. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 4, dropped: 4, kept: 0 }),
    "Delete list Work? Its 4 saved items will be removed. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 1, dropped: 1, kept: 0 }),
    "Delete list Work? Its 1 saved item will be removed. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 3, dropped: 0, kept: 3 }),
    "Delete list Work? Its 3 items are kept because they are also pinned or in other lists. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 1, dropped: 0, kept: 1 }),
    "Delete list Work? Its 1 item is kept because it is also pinned or in another list. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 6, dropped: 4, kept: 2 }),
    "Delete list Work? 4 saved items will be removed; 2 that are also pinned or in other lists are kept. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 3, dropped: 1, kept: 2 }),
    "Delete list Work? 1 saved item will be removed; 2 that are also pinned or in other lists are kept. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 5, dropped: 4, kept: 1 }),
    "Delete list Work? 4 saved items will be removed; 1 that is also pinned or in another list is kept. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", { total: 2, dropped: 1, kept: 1 }),
    "Delete list Work? 1 saved item will be removed; 1 that is also pinned or in another list is kept. Clipboard history is not affected.",
  );
  assert.equal(
    history.deleteListMessage("Work", null),
    "Delete list Work? It is empty. Clipboard history is not affected.",
  );

  // listErrorMessage for every status and fallback.
  assert.equal(history.listErrorMessage("name-empty"), "List names cannot be empty");
  assert.equal(history.listErrorMessage("name-too-long"), "List names can have at most 40 characters");
  assert.equal(history.listErrorMessage("name-reserved"), "“Clipboard” is reserved; choose another list name");
  assert.equal(history.listErrorMessage("name-taken"), "A list with that name already exists");
  assert.equal(history.listErrorMessage("lists-full"), "List limit reached (100); delete a list first");
  assert.equal(history.listErrorMessage("list-full", "Work"), "Work is full (100 items); remove an item first");
  assert.equal(history.listErrorMessage("list-full", ""), "List is full (100 items); remove an item first");
  assert.equal(history.listErrorMessage("items-full"), "Saved item limit reached (1000); remove a saved item first");
  assert.equal(history.listErrorMessage("oversized"), "Saved items would exceed their size limit");
  assert.equal(history.listErrorMessage("invalid"), "Could not update lists");
  assert.equal(history.listErrorMessage("missing"), "Could not update lists");
  assert.equal(history.listErrorMessage(undefined), "Could not update lists");

  // Create-and-add composition: createList followed by addEntryToList / addItemToList on the resulting store.
  const createdNew = history.createList(pickerStore, "  Client\tNotes ", { createdAt });
  assert.equal(createdNew.status, "ok");
  const addedFresh = history.addEntryToList(createdNew.store, createdNew.listId, "fresh client note", { savedAt });
  assert.equal(addedFresh.status, "ok");
  assert.equal(addedFresh.store.lists.length, 4);
  assert.equal(addedFresh.store.lists[3].name, "Client Notes");
  assert.deepEqual(addedFresh.store.lists[3].items, [addedFresh.itemId]);
  const serializedFresh = history.serializeStore(addedFresh.store);
  assert.equal(serializedFresh.status, "ok");
  assert.deepEqual(history.parseStore(serializedFresh.text), {
    status: "ok",
    store: serializedFresh.store,
    migrated: false,
  });

  // Create-and-add reusing an already saved item via addItemToList.
  const createdForExisting = history.createList(pickerStore, "Shared", { createdAt });
  assert.equal(createdForExisting.status, "ok");
  const addedSaved = history.addItemToList(createdForExisting.store, createdForExisting.listId, "ia");
  assert.equal(addedSaved.status, "ok");
  assert.equal(addedSaved.store.items.length, pickerStore.items.length);
  assert.deepEqual(history.itemListNames(addedSaved.store, "ia"), ["Work", "Design Tokens", "Shared"]);
}

// One saved match per item, in tab order, even when several lists share it.
{
  const item = (id, text, name) => ({ id, entry: { type: "text", text }, name, savedAt });
  const searchStore = deepFreeze({
    items: [
      item("ipin", "ship pin"),
      item("inote", "ship note"),
      item("isite", "https://ship.example.com"),
      item("inamed", "old payload", "Ship checklist"),
      { id: "ibad", entry: { type: "unknown" } },
    ],
    pinned: ["ipin"],
    lists: [
      { id: "lwork", name: "Work", items: ["isite", "ipin", "inote", "ibad", "imissing"] },
      { id: "lssh", name: "SSH", items: ["inote", "inamed", "isite"] },
    ],
  });
  const listed = history.prepareListedRows(searchStore);
  assert.deepEqual(listed.map(r => [r.itemId, r.listLabel, r.stored, r.pinned]), [
    ["isite", "Work +1", true, false], ["inote", "Work +1", true, false], ["inamed", "SSH", true, false],
  ]);
  // Counting references never inspects payloads, even for an unrenderable item.
  assert.equal(history.listedItemCount(searchStore), 4);
  const validStore = {
    version: 2, items: searchStore.items.slice(0, 4), pinned: ["ipin"],
    lists: [{ ...searchStore.lists[0], createdAt, items: ["isite", "ipin", "inote"] },
      { ...searchStore.lists[1], createdAt }],
  };
  assert.equal(history.serializeStore(validStore).status, "ok");
  assert.equal(history.listedItemCount(validStore), history.prepareListedRows(validStore).length);
  const guardedItems = validStore.items.map(({ id }) => ({
    id,
    get entry() { throw new Error("count inspected entry"); },
  }));
  assert.equal(history.listedItemCount({ ...validStore, items: guardedItems }), 3);
  assert.equal(history.listedItemCount(null), 0);
  for (const [names, label] of [[[], ""], [["Work"], "Work"], [["Work", "SSH"], "Work +1"],
    [["Work", "SSH", "Docs"], "Work +2"]]) assert.equal(history.listSubtitleLabel(names), label);

  const pins = history.storePins(searchStore);
  const keys = Object.freeze(history.pinnedKeySet(pins));
  const prepared = history.preparePins(pins);
  const recent = history.prepareRows(["ship note", "ship note", "old payload", "ship recent",
    "ship pin", "https://ship.example.com"]);
  const search = (query, limit = 60, filter = "all") =>
    history.displaySections(prepared, recent, query, limit, filter, keys, listed);
  for (const query of ["", "  \t "]) {
    const baseline = history.displaySections(prepared, recent, query, 60, "all", keys);
    assert.deepEqual(search(query), baseline);
    assert.deepEqual([baseline.lists, baseline.listsCount, baseline.recent.length, baseline.total], [[], 0, 5, 6]);
  }
  const legacy = history.displaySections(prepared, recent, "ship", 60, "all", keys);
  assert.deepEqual([legacy.lists, legacy.listsCount, legacy.recentCount], [[], 0, 4]);
  const items = Array.from({length: 61}, (_, i) => item("ib" + i, "batch " + (i + 1)));
  const batchRows = history.prepareListedRows({items, pinned: [],
    lists: [{id: "lbatch", name: "Batch", items: items.map(i => i.id)}]});
  const batch = history.displaySections([], history.prepareRows(["batch 1", "batch 61"]),
    "batch", 60, "all", undefined, batchRows);
  assert.deepEqual(batch.recent.map(r => r.previewText), ["batch 61"]);
  assert.deepEqual([batch.lists.length, batch.listsCount, batch.recentCount, batch.total], [60, 61, 1, 62]);
  const capped = search(" SHIP ", 1);
  assert.deepEqual(capped.pinned.map(r => r.itemId), ["ipin"]);
  assert.deepEqual(capped.lists.map(r => r.itemId), ["isite"]);
  assert.deepEqual(capped.recent.map(r => r.previewText), ["ship note"]);
  assert.deepEqual([capped.listsCount, capped.recentCount, capped.total], [3, 3, 7]);
  const textOnly = search("ship", 60, "text");
  assert.deepEqual(textOnly.lists.map(r => r.itemId), ["inote", "inamed"]);
  assert.equal(textOnly.total, 4);
  const links = search("ship", 0, "links");
  assert.deepEqual([links.pinned, links.lists, links.listsCount, links.recentCount, links.total], [[], [], 1, 1, 2]);
}
// A saved image has a private path. Its stock source path is a second match
// key, and only a matching list result should hide that history copy.
{
  const savedImage = {
    id: "iimg", entry: { type: "image", path: "/private/copy.png", mime: "image/png" },
    sourcePath: "/stock/original.png", savedAt,
  };
  const listed = history.prepareListedRows({
    items: [savedImage], pinned: [], lists: [{ id: "lwork", name: "Work", items: ["iimg"] }],
  });
  const images = history.prepareRows([
    { type: "image", path: "/stock/original.png", mime: "image/png", capturedAt: "2026-11-22T10:00:00Z" },
  ]);
  const search = query => history.displaySections([], images, query, 60, "images", undefined, listed);
  const both = search("screenshot");
  assert.deepEqual([both.listsCount, both.recentCount], [1, 0]);
  const stockOnly = search("2026-11-22");
  assert.deepEqual([stockOnly.listsCount, stockOnly.recentCount], [0, 1]);
}
assert.equal(history.sectionCaption("lists", 5), "LISTS · 5");
assert.equal(history.previewCaption("text", 2, 5, "lists"), "TEXT · LISTS 2 OF 5");
assert.equal(history.previewCaption("text", 1, 3, "pinned"), "TEXT · PINNED 1 OF 3");
for (const [pins, items, message] of [
  [0, 0, "Delete entire clipboard history?"],
  [1, 0, "Delete clipboard history? 1 pinned entry is kept."],
  [3, 0, "Delete clipboard history? 3 pinned entries are kept."],
  [0, 1, "Delete clipboard history? 1 list item is kept."],
  [0, 12, "Delete clipboard history? 12 list items are kept."],
  [1, 1, "Delete clipboard history? 1 pinned entry and 1 list item are kept."],
  [3, 12, "Delete clipboard history? 3 pinned entries and 12 list items are kept."],
]) assert.equal(history.clearHistoryMessage(pins, items), message);
for (const hasLists of [true, false]) {
  const hints = ["Ctrl+J/K move", "Ctrl+Space expand", "Ctrl+E edit", "Ctrl+1–5 filter", "Ctrl+P pin", "Ctrl+L list"];
  if (hasLists) hints.push("Tab lists");
  hints.push("Enter paste", "Shift+Enter copy");
  for (const level of [0, 1, 2]) {
    assert.equal(history.footerHints(hasLists, level), hints.join("  ·  "));
    if (level < 2) hints.splice(1, 1);
  }
  assert.equal(history.footerHints(hasLists, 3), hints.join(" · "));
  assert.equal(history.footerHints(hasLists, 4), hints.slice(1).join(" · "));
  assert.equal(history.footerHints(hasLists, 5), hints.slice(2).join(" · "));
}

// Merge candidates can come from independently edited version-2 stores. Every
// reference uses the winning item id, even across item/list id collisions.
{
  const text = (id, value, name = "") => ({ id, entry: { type: "text", text: value }, name, savedAt: "t" });
  const list = (id, name, items) => ({ id, name, items, createdAt: "base" });
  const base = {
    items: [text("ia", "alpha"), text("ib", "beta", "keep")],
    pinned: ["ib"],
    lists: [list("la", "Work", ["ia"]), list("lb", "Other", ["ib"])],
  };
  const other = {
    items: [text("ix", "alpha", "from remote"), text("ia", "new"), text("iy", "beta", "discard"), text("la", "last")],
    pinned: ["ix", "iy", "ia"],
    lists: [list("lb", "Renamed", ["ix", "la"]), list("lz", "wOrK", ["ia", "ix"]), list("ib", "Inbox", ["iy", "la"])],
  };
  const originals = structuredClone([base, other]);
  const merged = history.mergeStores(base, other);
  assert.equal(merged.status, "ok");
  const store = merged.store;
  const [alpha, beta, fresh, last] = store.items;
  assert.deepEqual(store.items.map(i => i.entry.text), ["alpha", "beta", "new", "last"]);
  assert.deepEqual([alpha.name, beta.name], ["from remote", "keep"]);
  assert.deepEqual(store.pinned, ["ib", "ia", fresh.id]);
  assert.deepEqual(store.lists.map(l => l.name), ["Work", "Other", "Inbox"]);
  assert.deepEqual(store.lists.map(l => l.items), [["ia", fresh.id], ["ib", "ia", last.id], ["ib", last.id]]);
  assert.equal(new Set(store.items.concat(store.lists).map(record => record.id)).size, 7);
  assert.equal(history.serializeStore(store).status, "ok");
  assert.deepEqual(history.mergeStores(store, other), { status: "noop", store });
  assert.equal(history.mergeStores(store, base).status, "noop");
  assert.deepEqual([base, other], originals);
  const byIdFirst = history.mergeStores(base, {
    items: [text("ix", "alpha")], pinned: [], lists: [list("lb", "Work", ["ix"])],
  });
  assert.deepEqual(byIdFirst.store.lists.map(l => l.items), [["ia"], ["ib", "ia"]]);
  for (const name of ["Work", "a".repeat(37) + "😀x"]) {
    const prefix = name === "Work" ? name : "a".repeat(37);
    const left = {items: [text("ia", "alpha")], pinned: [], lists: [
      list("la", name, ["ia"]), list("lc", prefix + " 2", []),
    ]};
    const archive = list("la", "Archive", ["ic"]);
    const work = list("lb", name, ["ib"]);
    for (const lists of [[archive, work], [work, archive]]) {
      const right = {items: [text("ib", "beta"), text("ic", "gamma")], pinned: [], lists};
      const merged = history.mergeStores(left, right);
      assert.equal(merged.status, "ok");
      assert.deepEqual(merged.store.lists, [
        list("la", name, ["ia", "ic"]), list("lc", prefix + " 2", []), list("lb", prefix + " 3", ["ib"]),
      ]);
      assert.equal(history.mergeStores(merged.store, right).status, "noop");
    }
    left.lists.pop();
    const result = history.mergeStores(left, {items: [text("ib", "beta"), text("ic", "gamma")], pinned: [], lists: [work, archive]});
    assert.deepEqual(result.store.lists, [list("la", name, ["ia", "ic"]), list("lb", prefix + " 2", ["ib"])]);
  }
  const unique = history.mergeStores(base, { items: [text("iz", "z")], pinned: ["iz"], lists: [list("lc", "Z", [])] });
  assert.equal(unique.store.items.at(-1).id, "iz");
  assert.equal(unique.store.lists.at(-1).id, "lc");

  function expectLimit(left, right, status) {
    const before = structuredClone(left);
    assert.deepEqual(history.mergeStores(left, right), { status, store: before });
    assert.deepEqual(left, before);
  }
  function batch(count, key, asPins) {
    const items = Array.from({length: count}, (_, i) => text(key + i, key + i));
    const ids = items.map(i => i.id);
    const lists = [];
    if (!asPins) {
      for (let i = 0; i < ids.length; i += history.maxListItems)
        lists.push(list("list" + i, "List " + i, ids.slice(i, i + history.maxListItems)));
    }
    return { items, pinned: asPins ? ids : [], lists };
  }
  expectLimit(batch(history.maxPins, "a", true), batch(1, "b", true), "pins-full");
  expectLimit(batch(history.maxListItems, "a", false), batch(1, "b", false), "list-full");
  expectLimit(batch(history.maxSavedItems, "a", false), batch(1, "b", true), "items-full");
  const emptyLists = { items: [], pinned: [], lists: Array.from({length: history.maxLists}, (_, i) => list("l" + i, "L" + i, [])) };
  expectLimit(emptyLists, { items: [], pinned: [], lists: [list("la", "extra", [])] }, "lists-full");
  const long = (key, count, char) => {
    const s = batch(count, key, true);
    for (const i of s.items) i.entry.text = i.id + char.repeat(history.maxEntryTextLength - i.id.length);
    return s;
  };
  expectLimit(long("a", 3, "x"), long("b", 2, "x"), "aggregate-text-limit");
  expectLimit(long("a", 1, "界"), long("b", 1, "界"), "file-size-limit");
}

{
  const name = "a".repeat(64) + ".png";
  const image = (id, path) => ({ id, entry: { type: "image", path, mime: "image/png" }, savedAt: "t", sourcePath: "/stock/image" });
  const items = [image("ix", "/old/" + name), image("iy", "/old/sub/" + name),
    image("iz", "/old2/" + name), image("iw", "/old/other.png"), image("iv", "/old/" + name + ".tmp"),
    { id: "it", entry: { type: "text", text: "/old/" + name }, savedAt: "t" }];
  const original = { items, pinned: items.map(i => i.id), lists: [] };
  const moved = history.rerootImagePaths(original, "/old", "/new");
  assert.equal(moved.items[0].entry.path, "/new/" + name);
  assert.equal(moved.items[0].sourcePath, "/stock/image");
  assert.deepEqual(moved.items.slice(1), items.slice(1));
  assert.equal(items[0].entry.path, "/old/" + name);
  const single = i => ({ items: [i], lists: [], pinned: [i.id] });
  assert.equal(history.mergeStores(single(moved.items[0]), single(image("ib", "/remote/" + name))).status, "noop");
  const jpg = single(image("ia", "/new/" + "a".repeat(64) + ".jpg"));
  const jpeg = image("ib", "/remote/" + "a".repeat(64) + ".jpeg");
  jpeg.sourcePath = "/stock/another";
  assert.deepEqual(history.mergeStores(jpg, single(jpeg)), {status: "noop", store: jpg});
  assert.deepEqual(history.rerootImagePaths(original, "/old/", "/new/"), moved);
  const first = image("ic", "/new/" + name);
  first.sourcePath = "/stock/first";
  const second = image("id", "/new/" + "b".repeat(64) + ".png");
  second.sourcePath = "/stock/second";
  for (const sourcePath of [first.sourcePath, first.entry.path]) {
    const result = history.mergeStores(single(first), single({...second, sourcePath}));
    assert.equal(result.status, "ok");
    assert.deepEqual(result.store.pinned, [first.id, second.id]);
    assert.equal(result.store.items[1].sourcePath, undefined);
    // A history path shared by two different images is cleared from both; an alias
    // that only collides with the other item's own path stays on its owner.
    assert.equal(result.store.items[0].sourcePath, sourcePath === first.sourcePath ? undefined : first.sourcePath);
    assert.equal(first.sourcePath, "/stock/first");
  }
  {
    // Deleting the base pin must not take the incoming image's history copy with it.
    const merged = history.mergeStores(single(first), single({...second, sourcePath: first.sourcePath})).store;
    const incomingHistory = { type: "image", path: first.sourcePath, mime: "image/png" };
    assert.equal(history.findSavedItem(merged, incomingHistory), "");
  }
  const oldFirst = image("ic", "/old/" + name);
  const aliased = {items: [oldFirst, {...second, sourcePath: first.entry.path}], pinned: ["ic", "id"], lists: []};
  assert.equal(history.serializeStore(aliased).status, "ok");
  const relocated = history.rerootImagePaths(aliased, "/old", "/new");
  assert.equal(history.mergeStores(history.emptyStore(), relocated).status, "ok");
  assert.equal(relocated.items[1].sourcePath, undefined);
  assert.equal(aliased.items[1].sourcePath, first.entry.path);
  const reverseAlias = history.mergeStores(single({...first, sourcePath: second.entry.path}), single(second));
  assert.equal(reverseAlias.status, "ok");
  assert.equal(reverseAlias.store.items[0].sourcePath, undefined);
  const bridge = { ...first, id: "ie", sourcePath: second.sourcePath };
  const separate = {items: [first, second], pinned: ["ic", "id"], lists: []};
  for (const [base, other] of [[separate, single(bridge)], [single(bridge), separate]]) {
    const result = history.mergeStores(base, other);
    assert.equal(result.status, base === separate ? "noop" : "ok");
    assert.deepEqual(result.store.items.map(i => i.entry.path), [first.entry.path, second.entry.path]);
    assert.equal(history.mergeStores(result.store, other).status, "noop");
    if (base !== separate) assert.equal(result.store.items[1].sourcePath, undefined);
  }
}

{
  const name = "saved-items.sync-conflict-20261130-090123-ABC2DEF.json";
  assert.equal(history.isConflictName(name), true);
  for (const invalid of [null, "../" + name, name + "\n", name + ".bak", name.toLowerCase(), name.replace("ABC2", "ABC1"), name.replace("090123", "90123")])
    assert.equal(history.isConflictName(invalid), false);
  const dir = "/home/fixture/images";
  const image = "a".repeat(64) + ".jpg";
  const entries = [{type: "text", text: "note"}, {type: "image", path: dir + "/" + image},
    {type: "image", path: dir + "/" + image}, {type: "image", path: dir + "/sub/" + image}];
  assert.deepEqual(history.storeImageNames({items: entries.map(entry => ({entry}))}, dir), [image]);
}

console.log("clipboard history model: ok");
