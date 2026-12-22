import { decodeKey } from "../utils/decode-key";

describe("decodeKey", () => {
  it.each([
    ["plain", "plain"],
    ["a&#34;b", 'a"b'],
    ["row-a&#34;b", 'row-a"b'],
    ["x&amp;y", "x&y"],
    ["1&notes", "1&notes"],
    ["/u?a=1&reg=2", "/u?a=1&reg=2"],
    ["a&#43;b", "a+b"],
    ["&amp;amp;", "&amp;"],
    ["&lt;b&gt;", "<b>"],
    ["a\0b", "a\uFFFDb"],
    ["a\rb", "a\nb"],
    ["a\r\nb", "a\nb"],
    ["a&#13;b", "a\rb"],
    ['a"b', 'a"b'],
    ['a"b&amp;c', 'a"b&c'],
  ])("%j is %j", (sent, want) => {
    expect(decodeKey(sent)).toBe(want);
    // The row that the page makes of the same text. A quote is never bare there.
    const row = document.createElement("div");
    row.innerHTML = `<p data-key="${sent.replace(/"/g, "&quot;")}"></p>`;
    expect(decodeKey(sent)).toBe(row.firstElementChild!.getAttribute("data-key"));
  });
});
