import { CONTENT, isOnlyText, scan, type Context } from "../state/html-scanner";

/** The place after the pieces, one after the other. */
const after = (...pieces: string[]): Context => pieces.reduce((at, html) => scan(at, html).end, CONTENT);

const parsed = (html: string): HTMLElement => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
};

let seed = 7;
const random = (n: number): number => {
  seed = (Math.imul(seed, 48271) >>> 0) % 2147483647;
  return seed % n;
};

const CLOSED = "text, template, noscript";

/** What the parser makes of a comment that comes after the HTML. */
const takesComment = (html: string): boolean => {
  const page = parsed(`${html}<!--MARK-->`);
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_COMMENT);
  while (walk.nextNode()) {
    if ((walk.currentNode as Comment).data === "MARK") return !walk.currentNode.parentElement!.closest(CLOSED);
  }
  return false;
};

describe("a place in HTML", () => {
  const content = [
    "", "text", "a < b", "a <3", "<p>", "<p>x</p>", "<br/>", '<a title="a > b">', "<a title='\"'>",
    "<a title=a\"b>", '<a b"c>', '<a ="x">', "<a b = 'x>y' >", "<!-- x -->", "<!-->", "<!--->", "<!--x--!>",
    "<!--a--b-->", "<!doctype html>", "<?xml ?>", "</ x>", "</>", "<textarea><b></textarea>", "<TITLE><b></title >",
    "<script>if (a</script/2) '<b>'</script>", "<script><!-- <script> </script> --></script>",
    "<script><!-- </script>", "<script><!--><script></script>", "<select><option>a</select>", "<select>", "<select><option>", "<svg><path/>",
    "<svg><text>a</text>", "<template><p></template>", "<style>a>b{}</style>", "<pre>",
  ];
  const notContent = [
    "<", "<p", "<p ", "</p", "<!", "<!-", "<!--", "<!---", "<!--!>", "<a title", "<a title=", '<a title="', '<a title=">', "<a title=x",
    '<a title="x"', "<br/", "<!-- x", "<!-- x -", "<!-- x --", "<!doctype", "<?xml", "<textarea>", "<title>a", "<style>", "<script>",
    "<script></scr", "<script></script", "<script></scripts>", "<script><!--<script></script>", 
    "<svg><text>", "<template>", "<template><template></template>", "<noscript>", "<noscript><p>", "<plaintext></plaintext>",
  ];
  it.each(content)("is content after %s", (html) => {
    expect(after(html).inContent).toBe(true);
    expect(takesComment(html)).toBe(true);
  });
  it.each(notContent)("is not content after %s", (html) => {
    expect(after(html).inContent).toBe(false);
  });

  it("is the same after pieces of any size", () => {
    for (const html of [...content, ...notContent]) {
      const [whole, letters] = [after(html), after(...html)];
      expect([html, letters.inContent]).toEqual([html, whole.inContent]);
      expect([html, letters.kind, letters.open]).toEqual([html, whole.kind, whole.open]);
    }
  });

  it("knows a text that the next piece can change", () => {
    for (const html of ["a &", "a &#", "a &#38", "a &amp", "a &notin"]) expect([html, after(html).inContent]).toEqual([html, false]);
    for (const html of ["a & ", "a &amp;", "a & b", "&notin<br>"]) expect([html, after(html).inContent]).toEqual([html, true]);
    expect(after("a &notin", "; b").inContent).toBe(true);
    expect(isOnlyText(CONTENT, "a &notin")).toBe(false);
  });

  it("knows what the parser puts before a table", () => {
    const strays = (html: string) => scan(CONTENT, html).tokens.filter(({ stray }) => stray).map(({ tag }) => tag).join();
    expect(strays("<table> <tr> <td>a<div></div></table>b")).toBe("");
    expect(strays("<table>a<tr>b<div></div><td></table>")).toBe("#text,#text,div");
    expect(strays("<table><style></style><textarea></textarea></table>")).toBe("textarea");
    expect(isOnlyText(after("<table>"), " ")).toBe(true);
    expect(isOnlyText(after("<table>"), "a")).toBe(false);
  });

  it("knows when a value changes nothing", () => {
    expect(isOnlyText(CONTENT, "a &lt; b")).toBe(true);
    expect(isOnlyText(CONTENT, "a < b")).toBe(false);
    expect(isOnlyText(after('<a title="'), "a'b>")).toBe(true);
    expect(isOnlyText(after('<a title="'), 'a"')).toBe(false);
    expect(isOnlyText(after("<a "), "hidden")).toBe(false);
  });
});

it("agrees with the parser for random HTML", () => {
  const pieces = [
    "<", "</", ">", "/", "=", '"', "'", " ", "-", "--", "<!--", "-->", "!", "a", "x y", "p", "<b>", "</b>", "<p ", "<p>", "</p>", "<br>",
    ' t="', " t='", " t=", "<script>", "</script>", "<script", "<style>", "</style>", "<textarea>", "</textarea>", "<title>", "</title>",
    "<svg>", "</svg>", "<path/>", "<text>", "</text>", "<select>", "</select>", "<option>", "<template>", "</template>", "\n", "<?", "<!x",
  ];
  let content = 0;
  let missed = 0;
  const wrong: string[] = [];
  for (let n = 0; n < 6000; n++) {
    const html = Array.from({ length: 1 + random(9) }, () => pieces[random(pieces.length)]);
    const takes = takesComment(html.join(""));
    if (!after(...html).inContent) missed += takes ? 1 : 0;
    else if (takes) content++;
    else wrong.push(html.join(""));
  }
  expect(wrong).toEqual([]);
  expect(content).toBeGreaterThan(1000);
  // Elements that the parser closes by itself, and a <title> in an svg.
  expect(missed).toBeLessThan(content / 10);
});

describe("the elements around a place", () => {
  const around = (html: string): string[] => {
    const page = parsed(`${html}<!--MARK-->`);
    const walk = document.createTreeWalker(page, NodeFilter.SHOW_COMMENT);
    walk.nextNode();
    const names: string[] = [];
    for (let el = walk.currentNode.parentElement!; el !== page; el = el.parentElement!) names.unshift(el.localName);
    return names.filter((name) => name !== "tbody"); // the parser adds it
  };

  it.each([
    ["<ul><li>a<li>b", "ul,li"], ["<ul><li>a<ul><li>b", "ul,li,ul,li"], ["<p>a<div>", "div"], ["<p>a<span><div>", "div"], ["<div><p></div>", ""],
    ["<dl><dt>a<dd>", "dl,dd"], ["<table><tr><td>a<tr><td>", "table,tr,td"], ["<table><tr><td><p></table>", ""], ["<a>a<a>", "a"],
    ["<b><p></b>", "p"], ["<span><div></span>", "span,div"], ["<button><p></button>", ""], ["<svg><path/>", "svg"], ["<svg><g>", "svg,g"], ["<svg><p>", "p"], ["<div><svg></div>", ""],
    ["<svg><input>", "svg,input"], ["<svg><g><a></g>", "svg"], ["<svg><desc><p>a<p>", "svg,desc,p"], ["<svg></svg><p>", "p"],
    ["<svg><style><g>", "svg,style,g"], ["<svg><title><b>", "svg,title,b"], ["<svg><title>x</title>", "svg"], ["<svg><textarea><li>", "li"],
    ["<select><option>a<option>", "select,option"], ["<select><option><input>", ""], ["<select><optgroup><option><optgroup>", "select,optgroup"], ["<select><option><select>", ""],
    ["<p>a<xmp></xmp>", ""], ["<div/>", "div"], ["<div></ul>", "div"], ["<ul></li>", "ul"], ["<li><ul></li>", "li,ul"], ["<h1><h2>", "h2"],
  ])("after %s", (html, names) => {
    expect(around(html).join()).toBe(names);
    expect(after(html).open.join()).toBe(names);
    expect(after(html).loose).toEqual([]);
  });

  it.each([["<div><b></div>", "b"], ["<p><a><i></p>", "a,i"], ["<p><b><div>", "b"], ["<b><i></b>", "i"], ["<div><b></div></b>", ""], ["<table><tr><td><b></table>", ""]])(
    "the parser opens again what is loose after %s", (html, names) => expect(after(html).loose.join()).toBe(names)
  );

  it("agree with the parser for random HTML", () => {
    const tags = "ul li ol p div b a i span section dl dt dd button h1 option label form".split(" ");
    let same = 0;
    const other: string[] = [];
    for (let n = 0; n < 5000; n++) {
      const piece = () =>
        random(6) ? `<${random(5) < 2 ? "/" : ""}${tags[random(tags.length)]}>` : ["x", "<br>", "<table><tr><td>", "</table>"][random(4)];
      const html = Array.from({ length: 1 + random(7) }, piece).join("");
      const { open, loose } = after(html);
      if (loose.length > 0) continue;
      if (open.join() === around(html).join()) same++;
      else other.push(`${html}: ${around(html)}, not ${open}`);
    }
    expect(same).toBeGreaterThan(4500);
    // The scanner does not know the rules for a formatting element with a block in it.
    if (other.length > 25) throw new Error(other.join("\n"));
  });
});
