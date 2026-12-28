import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { decode } from "../state/decode";
import { mark } from "../state/marks";
import { merge, type Merged } from "../state/merge";
import { fullHTML, render, rowHTML, textsAround, rowIdsOf, type Rendered, type RowPlan } from "../state/render";
import { CONTENT, scan } from "../state/html-scanner";
import { rowForm } from "../state/row-element";
import { TreeRenderer } from "../state/tree-renderer";
import type { TreeNode } from "../types";

const TOKEN = /\[(\w+):/.exec(mark(0, ""))![1];
const NUMBER = new RegExp(` data-lvt-row="${TOKEN}:(\\d+):(\\d+):(\\d+)"`, "g");
const EMPTY = new RegExp(`<([^\\s<>]+) data-lvt-keep="${TOKEN}:(\\d+):(\\d+):(\\d+)">(?:</\\1>)?`, "g");
const COMMENTS = new RegExp(`<!--lvt[[\\]-]${TOKEN}:(\\d+)-->`, "g");

/** How many rows of the lists have their HTML here. The first one of a run has the count. */
const rowsIn = (html: string): number => [...html.matchAll(NUMBER)].reduce((n, m) => n + +m[3], 0);

/** Merge and Render change no tree. */
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(freeze);
  return value;
};

/** The HTML of a tree, in the shortest way. */
const htmlOf = (value: any): string => {
  if (value === null || typeof value !== "object") return String(value ?? "");
  const row = (slots: any): string => (value.s ?? []).map((text: string, i: number) => (i ? htmlOf(slots[i - 1]) : "") + text).join("");
  return value.d && value.s ? value.d.map(row).join("") : row(value);
};

const formOf = ({ s }: TreeNode) => rowForm(s!, CONTENT) ?? rowForm(s!, scan(CONTENT, "<svg>").end)!;

const parsed = (html: string): HTMLElement => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
};

/**
 * The full HTML, from the short one. The rows that it leaves out come from the
 * old list, because the page keeps its old elements for them.
 */
const filledIn = ({ html, lists }: Rendered): string =>
  html
    .replace(COMMENTS, "")
    .replace(NUMBER, "")
    .replace(EMPTY, (_, _tag, list, first, count) => {
      const { old, from } = lists[list];
      const { open } = formOf(old!);
      const places = from.slice(+first, +first + +count);
      const rows = places.map((place) => rowHTML(old!.d[place], old!.s!)).join("");
      const around = (place: number) => textsAround(old!.d[place], old!.s!, formOf(old!));
      const [{ lead }, { end }] = [around(places[0]), around(places.at(-1)!)];
      return rows.slice(lead.length, rows.length - end.length) + (open ? lead : "");
    });

/** Whether a mark is where the parser does not take it as a comment, or where none must be. */
const marksIn = (page: Element): number => {
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_COMMENT);
  let marks = page.querySelectorAll("[data-lvt-keep]").length;
  while (walk.nextNode()) {
    const { data } = walk.currentNode as Comment;
    if (data.includes(TOKEN) && !data.startsWith("lvt]")) marks++;
  }
  return marks;
};
/** An older parser drops the elements in a <select>, with their marks. Patch counts them, and then writes the full page. */
const isRefused = ({ html, marks }: Rendered): boolean => {
  const page = parsed(html);
  return page.querySelector("select") !== null && marksIn(page) < marks;
};

const strayMarks = ({ html, marks }: Rendered): string => {
  const page = parsed(html);
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_COMMENT);
  const found: Comment[] = [];
  while (walk.nextNode()) found.push(walk.currentNode as Comment);
  const ours = found.filter(({ data }) => data.includes(TOKEN));
  const empty = page.querySelectorAll("[data-lvt-keep]");
  const got = marksIn(page);
  if (got !== marks) return `${got} marks, not ${marks}`;
  for (const { parentElement } of ours) {
    if (parentElement!.closest("text, template")) return `a mark in ${parentElement!.outerHTML}`;
  }
  // A <p> without an end tag keeps a <noscript> open here. In a page with scripts, it is one text, but not in an svg.
  for (const [text] of html.replace(/<svg.*?<\/svg>/gs, "").matchAll(/<noscript.*?<\/noscript/gs)) if (text.includes(TOKEN)) return `a mark in ${text}`;
  ours.forEach((comment) => comment.remove());
  page.querySelectorAll("[data-lvt-row], [data-lvt-keep]").forEach((el) => {
    el.removeAttribute("data-lvt-row");
    el.removeAttribute("data-lvt-keep");
  });
  return page.innerHTML.includes(TOKEN) ? `a mark is in a text or a tag: ${page.innerHTML}` : "";
};

/** The page of the old tree. Each row of a list in `lists` says which one it is. */
function oldPage(old: TreeNode | undefined, lists: RowPlan[]): HTMLElement {
  const write = (node: any): string => {
    if (!Array.isArray(node?.s)) return fullHTML(node);
    const n = lists.findIndex((plan) => plan.old === node);
    const parts = (values: any): string =>
      node.s.map((text: string, i: number) => text + (i < node.s.length - 1 ? write(values[i]) : "")).join("");
    if (!Array.isArray(node.d)) return parts(node);
    return node.d
      .map((row: any, i: number) => (n < 0 ? parts(row) : parts(row).replace(/<[a-z][^\s/>]*/i, `$& data-old="${n}:${i}"`)))
      .join("");
  };
  return parsed(write(old));
}

/**
 * What the parser makes of the marks and the empty rows. The rows of a list must be
 * beside each other. Without the marks, and with the elements of the old page in the
 * place of each empty row, the page is that of the full HTML.
 */
function parsedProblem({ html, lists }: Rendered, old: TreeNode | undefined, full: string): string {
  const page = parsed(html);
  const rows: Element[][] = lists.map(() => []);
  for (const el of Array.from(page.querySelectorAll("[data-lvt-row], [data-lvt-keep]"))) {
    const number = el.getAttribute("data-lvt-row");
    const [list, first, count] = (number ?? el.getAttribute("data-lvt-keep"))!.split(":").slice(1).map(Number);
    if (number && count === 0) continue;
    rows[list].push(el);
    if (!number || count === 1) continue;
    for (let i = 1; i < count; i++) rows[list].push(rows[list].at(-1)!.nextElementSibling!);
    const last = rows[list].at(-1)!.getAttribute("data-lvt-row");
    if (last !== `${TOKEN}:${list}:${first + count - 1}:0`) return `the last row of a run has the number ${last}: ${page.innerHTML}`;
  }
  for (const els of rows) {
    if (els.some((el, i) => i > 0 && els[i - 1].nextElementSibling !== el)) return `rows that are not side by side: ${page.innerHTML}`;
  }
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_COMMENT);
  const comments: Comment[] = [];
  while (walk.nextNode()) comments.push(walk.currentNode as Comment);
  comments.forEach((comment) => comment.data.includes(TOKEN) && comment.remove());
  const before = oldPage(old, lists);
  for (const el of rows.flat()) {
    const keep = el.getAttribute("data-lvt-keep");
    el.removeAttribute("data-lvt-row");
    if (!keep) continue;
    const [, n, first, count] = keep.split(":").map(Number);
    lists[n].from.slice(first, first + count).forEach((place, i) => {
      const { old, from, form } = lists[n];
      const around = (at: number) => textsAround(old!.d[from[at]], old!.s!, form);
      if (i > 0 && !form.open) el.before(...Array.from(parsed(around(first + i - 1).end + around(first + i).lead).childNodes));
      el.before(before.querySelector(`[data-old="${n}:${place}"]`)!.cloneNode(true));
    });
    el.remove();
  }
  page.querySelectorAll("[data-old]").forEach((el) => el.removeAttribute("data-old"));
  page.normalize();
  const want = parsed(full);
  want.normalize(); // foster parenting can leave two texts
  return page.isEqualNode(want) ? "" : `${page.innerHTML}\nwant\n  ${want.innerHTML}`;
}

/** All that must be true for one step. Gives the problems. */
function check(tree: TreeNode, old: TreeNode | undefined, changes?: Merged["lists"]): string[] {
  const problems: string[] = [];
  const same = (what: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${what}:\n  ${JSON.stringify(got)}\nwant\n  ${JSON.stringify(want)}`);
  };
  const want = htmlOf(tree);
  same("the full HTML", fullHTML(tree), want);
  const parsedTree = JSON.parse(JSON.stringify(tree)); // no node of it was looked at before
  same("the ids", [...rowIdsOf(tree, changes)].sort(), [...rowIdsOf(parsedTree)].sort());
  for (const [name, rendered] of Object.entries({
    "without the old tree": render(tree),
    "all rows": render(tree, old),
    "short": render(tree, old, changes),
  })) {
    same(`${name}, filled in`, filledIn(rendered), want);
    if (isRefused(rendered)) continue;
    same(`${name}, the marks`, strayMarks(rendered), "");
    same(`${name}, the slots`, rendered.slots.every(({ html }) => fullHTML(old).includes(html)), true);
    rendered.lists.forEach((plan, n) => {
      const places = plan.from.filter((place) => place >= 0);
      same(`${name}, one place for one row`, new Set(places).size, places.length);
      same(`${name}, a place for each row`, plan.from.length, plan.now.d.length);
      const written = [
        ...[...rendered.html.matchAll(NUMBER)].map((m) => ({ at: m.index!, list: +m[1], first: +m[2], count: +m[3] })),
        ...[...rendered.html.matchAll(EMPTY)].map((m) => ({ at: m.index!, list: +m[2], first: +m[3], count: +m[4] })),
      ]
        .filter(({ list }) => list === n)
        .sort((a, b) => a.at - b.at)
        .flatMap(({ first, count }) => Array.from({ length: count }, (_, i) => first + i));
      same(`${name}, all rows in order`, written, plan.now.d.map((_: unknown, i: number) => i));
    });
    if (name !== "without the old tree") same(`${name}, the parsed page`, parsedProblem(rendered, old, want), "");
  }
  // A row that is left out has no slot that changed, so both write the same marks.
  if (changes) same("the marked slots", render(tree, old, changes).slots, render(tree, old).slots);
  return problems;
}

const list = (rows: any[], s = ['<li data-key="', '">', "</li>"], m: any = { idKey: "0" }): TreeNode => ({ d: rows, s, m });
const row = (key: string, text: unknown = key): any => ({ 0: key, 1: text });
const el = (html: string): TreeNode => ({ s: [html] });
const step = (tree: TreeNode, message: TreeNode) => {
  const { tree: next, lists } = merge(freeze(tree), freeze(message));
  freeze(next);
  const problems = check(next, tree, lists);
  if (problems.length) throw new Error(problems.join("\n\n"));
  return { all: render(next, tree), short: render(next, tree, lists), tree: next };
};
const htmlsOf = ({ slots }: Rendered): string[] => slots.map(({ html }) => html);
const count = (html: string, pattern: RegExp): number => [...html.matchAll(pattern)].length;

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR;
const fixtures = dir && existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
if (fixtures.length === 0) {
  (process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1" ? it : it.skip)("has the saved updates of core", () => {
    throw new Error(`no saved updates in LIVETEMPLATE_FIXTURES_DIR (${dir})`);
  });
}
for (const file of fixtures) it(`the updates of core: ${file}`, () => {
  let tree: TreeNode = {};
  JSON.parse(readFileSync(join(dir!, file), "utf8")).steps.forEach(({ message }: any, i: number) => {
    const decoded = decode(message);
    if (decoded.kind !== "page") throw new Error("no page");
    const { tree: next, lists } = merge(tree, decoded.update.tree);
    expect(check(next, i ? tree : undefined, lists)).toEqual([]);
    tree = next;
  });
});

describe("the HTML without marks", () => {
  it.each([
    [null, ""], [undefined, ""], [0, "0"], [false, "false"], [["a"], ""], [{ 0: "a" }, ""], [{ d: [{ 0: "a" }] }, ""],
    [{ s: ["<p>", "</p>"], 0: 1.5 }, "<p>1.5</p>"], [list([row("a"), row("b", null)]), '<li data-key="a">a</li><li data-key="b"></li>'],
  ])("of %j", (value, html) => {
    expect(fullHTML(value)).toBe(html);
    expect(fullHTML({ s: ["", ""], 0: value })).toBe(html);
    expect(new TreeRenderer().render({ s: ["", ""], 0: value })).toBe(html);
  });
});

describe("a mark", () => {
  const marksOf = (before: unknown, after: unknown, s = ["<main>", "<input></main>"]): string[] => {
    const { all, short } = step({ s, 0: before }, { 0: after });
    expect(short.slots).toEqual(all.slots);
    return htmlsOf(all);
  };

  it("is around a slot whose elements can be others", () => {
    expect(marksOf("", el("<p>a</p>"))).toEqual([""]);
    expect(marksOf(el("<p>a</p>"), "")).toEqual(["<p>a</p>"]);
    expect(marksOf(el("<p>a</p>"), el("<b>a</b>"))).toEqual(["<p>a</p>"]);
    expect(marksOf(el("<p>a</p>"), el("<p>a</p><p>b</p>"))).toEqual(["<p>a</p>"]);
    expect(marksOf("<p>a</p>", "<p>a</p>b")).toEqual(["<p>a</p>"]);
    expect(marksOf("", "a")).toEqual([""]);
    expect(marksOf(el("<li>a"), el("<li>b"))).toHaveLength(1); // no end tag: not known
  });

  it("is not around the same elements", () => {
    expect(marksOf("a", "b")).toEqual([]);
    expect(marksOf(el("<p>a</p> <br>x"), el('<p class="b"><i></i></p>\n<br>'))).toHaveLength(1);
    expect(marksOf(el("<p>a</p> <br>"), el('<p class="b"><i></i></p>\n<br/>'))).toEqual([]);
    expect(marksOf(el("<b>a</b>"), el("<b/>"))).toHaveLength(1); // no end, as it is in no svg
    expect(marksOf(el("<p>a</p> <br>"), el('<p class="b"><i></i></p>\n<br>'))).toEqual([]);
    expect(marksOf(el('<svg><path d="a"/></svg>'), el("<svg><g/><g></g></svg>"))).toEqual([]);
    expect(marksOf("", "a", ["<p>n: ", "</p>"])).toEqual([]);
    expect(marksOf("", "a", ["<p>", " items</p>"])).toEqual([]);
  });

  it("is around the smallest part that changed", () => {
    const tree = { s: ["", "<input>"], 0: { s: ["<p>", "</p><div>", "</div>"], 0: "a", 1: "" } };
    const { all } = step(tree, { 0: { 0: "b", 1: el("<b>x</b>") } });
    expect(all.html.split(TOKEN).join("T")).toBe("<p>b</p><div><!--lvt[T:0--><b>x</b><!--lvt]T:0--></div><input>");
  });

  it.each([
    ["a tag", ["<b ", ">x</b>"], "", "hidden"],
    ["the name of a tag", ["<h", ">x"], "1", "2"],
    ["an attribute value", ['<b title="', '">x</b>'], "", el("a")],
    ["an attribute without quotes", ["<b title=", ">x</b>"], "a", el("b")],
    ["a comment", ["<!-- ", " --><b></b>"], "", el("<p>")],
    ["a script", ["<script>", "</script>"], "", el("a()")],
    ["a style", ["<style>", "</style>"], "", el("a{}")],
    ["a textarea", ["<textarea>", "</textarea>"], "", "a"],
    ["a title", ["<title>", "</title>"], "", el("a")],
    ["a noscript", ["<noscript>", "</noscript>"], "", el("<img>")],
    ["a text of an svg", ["<svg><text>", "</text></svg>"], "", el("<tspan>a</tspan>")],
    ["a template", ["<template>", "</template>"], "", el("<p>a</p>")],
    ["a pre that begins with a line break", ["<pre>", "</pre>"], "", "\na"],
    ["the end of an open character", ["<p>a &not", "</p>"], "", el("in; b")],
    ["the start of an open character", ["<p>", "</p>"], "", el("a &notin")],
  ])("is never in %s", (_name, s, before, after) => {
    expect(marksOf(before, after, s)).toEqual([]);
    expect(marksOf(after, before, s)).toEqual([]);
    const inner = { s: ["<main>", "<i>", "</i></main>"], 0: { s, 0: before }, 1: "" };
    expect(htmlsOf(step(inner, { 0: { 0: after }, 1: el("<u></u>") }).all)).toEqual([""]);
  });

  it("is not in a pre before a line break, which the parser drops", () => {
    expect(marksOf(el("<b>x</b>"), "", ["<pre>", "\na</pre>"])).toEqual([]);
  });

  describe("when a branch does not end in content", () => {
    const [LINK, PLAIN] = [el('<a href="/x"'), el("<a")];
    it.each([
      ["a tag, both sides", LINK, PLAIN, ' class="c">', 1],
      ["an attribute value", el('<a title="a'), el('<a title="b" class="'), '">', 1],
      ["a comment", el("<!-- a"), el("<!-- b -- "), "-->", 1],
      ["raw text", el("<textarea>a"), el("<textarea x>b"), "</textarea>", 1],
      ["a tag, only the new side", el("<a>"), LINK, " c>", 1],
      ["a tag, only the old side", LINK, el("<a>"), " c>", 1],
      ["a script, only the new side", "", el("<script>"), "x</script>", 1],
    ])("%s", (_name, before, after, end, marks) => {
      const s = ["<main>", `${end}x`, "</a><input></main>"];
      const tree = { s, 0: before, 1: "" };
      const { all } = step(tree, { 0: after, 1: el("<i>new</i>") });
      expect(htmlsOf(all)).toEqual(marks ? [""] : []);
      step(tree, { 0: after });
      step(tree, { 1: el("<i>new</i>") });
    });

    it("has no mark until both sides are in content again", () => {
      const tree = { s: ["", "", "></a>", ""], 0: el("<b></b>"), 1: "", 2: "" };
      const { all } = step(tree, { 0: el('<a href="/x"'), 1: "hidden", 2: el("<i></i>") });
      expect(htmlsOf(all)).toEqual([""]);
    });
  });
});

describe("a list", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => row(`k${i}`));
  const page = (n: number, s?: string[]) => ({ s: ["<ul>", "</ul><p>", "</p>"], 0: list(rows(n), s), 1: "x" });

  it("writes one row of 1,000 when one changed", () => {
    const { all, short, tree } = step(page(1000), { 0: [["u", "k500", { 1: "new" }]] });
    expect([rowsIn(short.html), count(short.html, EMPTY)]).toEqual([1, 2]);
    expect(short.html.length).toBeLessThan(300);
    expect(short.marks).toBe(2);
    expect([rowsIn(all.html), all.marks]).toEqual([1000, 0]);

    const removed = step(tree, { 0: [["r", "k3"]] }).short;
    expect([rowsIn(removed.html), count(removed.html, EMPTY)]).toEqual([0, 1]);
    const added = step(tree, { 0: [["i", "k3", row("new")]] }).short;
    expect([rowsIn(added.html), count(added.html, EMPTY)]).toEqual([1, 2]);
    const beside = step(tree, { 1: "y" });
    expect([rowsIn(beside.short.html), count(beside.short.html, EMPTY)]).toEqual([0, 1]);
    expect(beside.all.lists).toEqual([]);
  });

  it("writes no row when only the order changed", () => {
    const keys = rows(1000).map((r) => r[0]).reverse();
    const { short } = step(page(1000), { 0: [["o", keys]] });
    expect([rowsIn(short.html), count(short.html, EMPTY)]).toEqual([0, 1]);
    expect(short.lists[0].from.slice(0, 2)).toEqual([999, 998]);
  });

  it("writes the last row of open rows, old and new", () => {
    const s = ['\n<li data-key="', '">', "\n"];
    const { tree, short } = step(page(9, s), { 1: "y" });
    expect([rowsIn(short.html), count(short.html, EMPTY)]).toEqual([1, 1]);
    const moved = step(tree, { 0: [["o", ["k8", "k7", "k6", "k5", "k4", "k3", "k2", "k1", "k0"]]] }).short;
    expect([rowsIn(moved.html), count(moved.html, EMPTY)]).toEqual([2, 1]);
  });

  it("is a place without rows when it became empty, and has no old HTML", () => {
    const { all, short } = step(page(3), { 0: { d: [], s: [""] } });
    for (const { html, slots, lists, marks } of [all, short]) {
      expect(html.split(TOKEN).join("T")).toBe("<ul><!--lvt-T:0--></ul><p>x</p>");
      expect([slots, lists[0].from, lists[0].old!.d.length, lists[0].key, marks]).toEqual([[], [], 3, "data-key", 1]);
    }
  });

  it("has numbers and a mark where the page had no list", () => {
    const { short } = step({ s: ["<ul>", "</ul>"], 0: el("<li>none</li>") }, { 0: list(rows(2)) });
    expect([htmlsOf(short), short.marks, rowsIn(short.html)]).toEqual([["<li>none</li>"], 1, 2]);
    expect(short.lists).toMatchObject([{ old: undefined, from: [-1, -1] }]);
    const back = step({ s: ["<ul>", "</ul>"], 0: list(rows(2)) }, { 0: el("<li>none</li>") }).short;
    expect([htmlsOf(back), back.lists]).toEqual([[fullHTML(list(rows(2)))], []]);
    const filled = step({ s: ["<ul>", "</ul>"], 0: { d: [], s: [""] } }, { 0: list(rows(2)) }).short;
    expect([filled.slots, rowsIn(filled.html), filled.lists[0].old!.d]).toEqual([[], 2, []]);
  });

  it("writes only the changed row of a list in a row", () => {
    const group = (key: string, n: number) => ({ 0: key, 1: list(rows(n)) });
    const groups = list([group("a", 50), group("b", 60)], ['<section data-key="', '"><ul>', "</ul></section>"]);
    const { short } = step({ s: ["", ""], 0: groups }, { 0: [["u", "b", { 1: [["u", "k9", { 1: "new" }]] }]] });
    expect([rowsIn(short.html), count(short.html, EMPTY)]).toEqual([2, 3]);
    expect(short.lists.map(({ now }) => now.d.length)).toEqual([2, 60]);
  });

  it("finds a row by its key when Merge does not say where it was", () => {
    const again = step(page(3), { 0: [["r", "k1"], ["a", [row("k1", "again")]]] }).short;
    expect(again.lists[0].from).toEqual([0, 2, 1]);
    const inFull = step(page(4), { 0: list([row("k3"), row("n"), row("k0")]) }).short;
    expect(inFull.lists[0].from).toEqual([3, -1, 0]);
    const twins = list([row("a", 1), row("a", 2), row("b")]);
    const { short } = step({ s: ["", ""], 0: twins }, { 0: list([row("b"), row("a", 1), row("a", 2), row("a", 3)]) });
    expect(short.lists[0].from).toEqual([2, 0, 1, -1]);
  });

  it("uses the places of Merge only for the old list of the page", () => {
    const groups = list([{ 0: "a", 1: list(rows(5)) }], ['<div data-key="', '">', "</div>"]);
    const message = { 0: [["u", "a", { 1: [["r", "k0"]] }], ["u", "a", { 1: [["r", "k1"]] }]] };
    const { short } = step({ s: ["", ""], 0: groups }, message);
    expect(short.lists[1].from).toEqual([2, 3, 4]);
  });

  it("writes all rows when the HTML of a row changed", () => {
    const message = { 0: [["a", [row("k9")], ['<li class="n" data-key="', '">', "</li>"], { idKey: "0" }]] };
    const { short } = step(page(2), message);
    expect([rowsIn(short.html), count(short.html, EMPTY), short.lists[0].from]).toEqual([3, 0, [0, 1, -1]]);
    const other = step(page(2), { 0: list(rows(2), ['<p data-key="', '">', "</p>"]) }).short;
    expect(other.lists[0].from).toEqual([-1, -1]);
  });

  it.each([
    ["data-key", ['<li id="', `" data-key="`, '">', "</li>"], "data-key"],
    ["id", ['<li id="', '">', "</li>"], "id"],
    ["content", ["<li>", "", "</li>"], undefined],
  ])("says which attribute has the key: %s", (_name, s, key) => {
    const rows = [{ 0: "a", 1: "b", 2: "c", _k: "a" }];
    const { short, tree } = step({ s: ["", ""], 0: list(rows, s, { idKey: "_k" }) }, { 0: [["a", [{ 0: "n", 1: "n", 2: "n", _k: "n" }]]] });
    expect(short.lists[0].key).toBe(key);
    expect([...rowIdsOf(tree)]).toEqual(key === "id" ? ["a", "n"] : []);
  });

  it("notes the ids in the rows that it does not write", () => {
    const inner = (...keys: string[]) => list(keys.map((k) => row(k)), ['<i id="', '">', "</i>"]);
    const outer = list([{ 0: "a", 1: inner("x&amp;y") }, { 0: "b", 1: inner("z") }], ['<li id="', '">', "</li>"]);
    const { short, tree } = step({ s: ["", "<p>", "</p>"], 0: outer, 1: "" }, { 1: "new" });
    expect(rowsIn(short.html)).toBe(0);
    expect([...rowIdsOf(tree)].sort()).toEqual(["a", "b", "x&y", "z"]);
  });

  describe("without numbers", () => {
    it.each([
      ["two elements", ['<dt data-key="', '">', "</dt><dd></dd>"]],
      ["two elements without end tags", ['<dt data-key="', '">', "<dd>x"]],
      ["two open elements", ['<li data-key="', '">', "<li>x"]],
      ["an element that the parser ends", ['<p data-key="', '"><b>', "</b><div>x</div></p>"]],
      ["a link in a link", ['<a data-key="', '">', '<a href="/">x</a></a>']],
      ["an end tag of the parent", ['<li data-key="', '">', "</ul><ul></li>"]],
      ["no element", ["", " ", ", "]],
      ["a comment after the element", ['<li data-key="', '">', "</li><!-- x -->"]],
      ["a name that is not complete", ["<h", ' title="', '">x</h1>']],
      ["a div without an end tag", ['<div data-key="', '">', ""]],
    ])("for rows with %s", (_name, s) => {
      const { all, short } = step(page(3, s), { 0: [["u", "k1", { 1: "new" }]] });
      for (const { html, lists } of [all, short]) expect([rowsIn(html), count(html, EMPTY), lists]).toEqual([0, 0, []]);
      expect(step(page(3, s), { 1: "y" }).short.html).not.toContain(TOKEN);
    });

    it.each(["</li><li>", "<li>", "</ul>", "<!--", "<select>", '<b title="', "<b>x", "</b>"])("for a value %s in one row", (html) => {
      const { short } = step(page(3), { 0: [["u", "k1", { 1: html }]] });
      expect(short.lists).toEqual([]);
      expect(step({ ...page(3), 0: list([row("a"), row("b", html)]) }, { 0: [["u", "b", { 1: "" }]] }).short.lists).toEqual([]);
    });

    it("for open options when a value leaves an element open, because the next option comes into it", () => {
      const s = ['<option data-key="', '">', ""];
      const options = (value: string) => ({ s: ["<datalist>", "</datalist>"], 0: list([row("a"), row("b", value), row("c")], s) });
      expect(step(options("x"), { 0: [["u", "a", { 1: "y" }]] }).short.lists.length).toBe(1);
      expect(step(options("<p>"), { 0: [["u", "a", { 1: "y" }]] }).short.lists).toEqual([]);
    });

    it("after an element that the parser opens again in each row", () => {
      const tree = { s: ["<p>", "</p><ul>", "</ul>"], 0: "<b>x", 1: list(rows(3)) };
      expect(step(tree, { 1: [["u", "k1", { 1: "y" }]] }).short.lists).toEqual([]);
    });

    it("for a <span> with an open <div>, because its end tag does not end the <div>", () => {
      const s = (tag: string) => [`<${tag} data-key="`, '">', `</${tag}>`];
      const change = { 0: [["u", "k1", { 1: "<div>" }]] };
      expect(step(page(3, s("span")), change).short.lists).toEqual([]);
      expect(step(page(3, s("li")), change).short.lists.length).toBe(1);
    });

    it("for a <span> with a </p> that can end a <p> around the list", () => {
      const s = (tag: string) => [`<${tag} data-key="`, '"><i></i>', `</${tag}>`];
      const change = { 0: [["u", "k1", { 1: "</p>" }]] };
      expect(step({ s: ["<p>", "</p>"], 0: list(rows(3), s("span")) }, change).short.lists).toEqual([]);
      expect(step(page(3, s("span")), change).short.lists.length).toBe(1);
    });

    it.each([
      ["an element", ['<tr data-key="', '"><div>q</div><td>', "</td></tr>"]],
      ["a text", ['<tr data-key="', '">', "<td>x</td></tr>"]],
      ["a form around it", ['<form data-key="', '"><tr><td>', "</td></tr></form>"]],
      ["a text before it", ['x<tr data-key="', '"><td>', "</td></tr>"]],
    ])("for a <tr> with %s that the parser puts before the table", (_name, s) => {
      const tree = { s: ["<table>", "</table>"], 0: list(rows(3), s) };
      expect(step(tree, { 0: [["u", "k1", { 1: "new" }]] }).short.lists).toEqual([]);
    });

    it.each(["p", "span"])("for a <foreignObject> with an open <%s>, because its end tag does not end it", (tag) => {
      const tree = { s: ["<svg>", "</svg><p>z</p>"], 0: list(rows(3), ['<foreignObject data-key="', `"><${tag}>`, "</foreignObject>"]) };
      expect(step(tree, { 0: [["u", "k1", { 1: "new" }]] }).short.lists).toEqual([]);
    });

    it("for open rows in an svg, where no element ends without an end tag", () => {
      const tree = { s: ["<svg>", "</svg>"], 0: list(rows(3), ['<p data-key="', '">', ""]) };
      expect(step(tree, { 0: [["u", "k1", { 1: "y" }]] }).short.lists).toEqual([]);
    });

    it("in a template or a raw text", () => {
      for (const tag of ["template", "textarea", "noscript"]) {
        const s = ['<option data-key="', '">', "</option>"];
        const { short } = step({ s: [`<${tag}>`, `</${tag}><b>`, "</b>"], 0: list(rows(2), s), 1: "" }, { 0: [["r", "k1"]], 1: el("<i></i>") });
        expect([short.lists, htmlsOf(short)]).toEqual([[], [""]]);
      }
    });
  });

  it.each([
    ["a row with a list of its own tag", ['<li data-key="', '"><ul><li>', "</li></ul></li>"]],
    ["a table in a cell", ['<tr data-key="', '"><td>', "<table><tr><td>x</table></tr>"]],
    ["an element of its own tag in it", ['<div data-key="', '"><div>', "</div></div>"]],
    ["an empty element of an svg", ['<circle data-key="', '" r="', '"/>']],
    ["a group in an svg", ['<g data-key="', '"><path/><text>', "</text></g>"]],
    ["an element without content", ['<input data-key="', '" title="a > b" value="', '"> > ']],
    ["a text around", [', <b data-key="', '">', "</b>.\n"]],
    ["no end tag", ['<tr data-key="', '"><td>', ""]],
  ])("with numbers for %s", (_name, s) => {
    const tag = s[0].startsWith("<tr") ? "table" : _name.includes("svg") ? "svg" : "main";
    const around = [`<${tag}>`, `</${tag}>`];
    const { short } = step({ s: around, 0: list(rows(5), s) }, { 0: [["u", "k1", { 1: "new" }]] });
    expect(rowsIn(short.html)).toBe(_name === "no end tag" ? 2 : 1);
  });

  it("writes all rows when a slot before it opened another element", () => {
    const tree = { s: ["", "<ul>", "</ul>"], 0: "", 1: list(rows(9)) };
    expect(rowsIn(step(tree, { 0: "<i></i>" }).short.html)).toBe(0);
    const { short } = step(tree, { 0: "<section>" });
    expect([rowsIn(short.html), count(short.html, EMPTY)]).toEqual([9, 0]);
  });

  it("in a <pre>: a line break after rows that are left out stays, so the slot gets its mark", () => {
    const tree = { s: ["<pre>", "", "</pre>"], 0: list(rows(3), ['<b data-key="', '">', "</b>"]), 1: "x" };
    expect(step(tree, { 1: "\n<i></i>" }).short.slots.map(({ html }) => html)).toEqual(["x"]);
  });

  it("has no mark when it became empty before a line break of a <pre>", () => {
    const tree = { s: ["<pre>", "\nline</pre>"], 0: list(rows(1), ['<b data-key="', '">', "</b>"]) };
    expect(step(tree, { 0: { d: [], s: [""] } }).short).toMatchObject({ html: "<pre>\nline</pre>", marks: 0 });
  });

  it("with numbers when a slot opens an element and another closes it", () => {
    const s = ['<li data-key="', '"', ">", "text", "</li>"];
    const link = { 0: "a", 1: el(' class="b"'), 2: el('<a href="/">'), 3: el("</a>") };
    const plain = { 0: "b", 1: "", 2: "", 3: "" };
    const { short } = step({ s: ["<ul>", "</ul>"], 0: list([link, plain], s) }, { 0: [["u", "b", { 2: el("<a>"), 3: el("</a>") }]] });
    expect([rowsIn(short.html), count(short.html, EMPTY), htmlsOf(short)]).toEqual([1, 1, ["", ""]]);
  });
});

describe("random trees", () => {
  // A generator with a fixed seed (mulberry32), so a failure repeats.
  const generator = (seed: number) => (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };

  type Slot = { kind: "text" } | { kind: "html" } | { kind: "if"; then: Template; or?: Template } | List;
  interface List {
    kind: "list";
    row: Template;
    idKey: string;
    or?: Template;
  }
  interface Template {
    s: string[];
    slots: Slot[];
  }

  const TEXTS = ["", "", "a", "; b", "b &amp; c", "&lt;p&gt;", " ", "\n", 0, 7, null];
  const HTML = ["", "<option>x</option>", "<input>", "<select>", "<p>x</p>", "<b>x</b>y", "<li>", "</div>", "<!-- c -->", "<br>", "<i>x</i> <i>y</i>", "<p>", "</p>", "<b>x", "</b>", "<a>", "a &notin"];
  const AROUND: string[][] = [
    ["<div>", "</div>"], ["<p>n: ", "</p>"], ["", ""], ["\n  ", "\n"], ["<pre>", "</pre>"], ["<svg><g>", "</g></svg>"], ["<b>", "</b><input>"],
    ["<textarea>", "</textarea>"], ["<select>", "</select>"], ['<i title="', '">t</i>'], ["<i ", ">t</i>"], ["<script>", "</script>"],
    ["<!-- ", " -->"], ["<noscript>", "</noscript>"], ["<svg><text>", "</text></svg>"], ["<template>", "</template>"], ["<title>", "</title>"],
  ];
  const LISTS: [string, string, string[], string][] = [
    ["<ul>", "</ul>", ['<li data-key="', '">', "</li>"], "0"],
    ["<ul>", "</ul>", ['\n  <li id="', '">', "\n</li> "], "0"],
    ["<ul>", "</ul>", ['\n  <li data-key="', '">', "\n"], "0"],
    ["<table>", "</table>", ['<tr data-key="', '"><td>', "</td></tr>"], "0"],
    ["<table><tbody>", "</tbody></table>", ['<tr id="', '"><td>', ""], "0"],
    ["<table>", "</table>", ['<tr data-key="', '"><td>', "</td><div>q</div></tr>"], "0"],
    ["<dl>", "</dl>", ['<dt data-key="', '">', "</dt><dd>x</dd>"], "0"],
    ["<div>", "</div>", ['<div hidden title="', '">', "</div>\n"], "_k"],
    ["<div>", "</div>", ['<p data-key="', '">', "</p>"], "0"],
    ["", "", ['<section id="', '">', "</section>"], "_k"],
    ["<datalist>", "</datalist>", ['<option data-key="', '">', ""], "0"],
    ["<p>", "</p>", ['<a href="x" data-key="', '">', "</a>", ""], "0"],
    ["<p>", "</p>", ["", ' <b title="', '">', "</b>\n"], "_k"],
    ["<select>", "</select>", ['<option data-key="', '">', "</option>"], "0"],
    ["<svg>", "</svg>", ['<circle data-key="', '"/>', ""], "0"],
    ["<svg><g>", "</g></svg>", ['<g data-key="', '"><path d=""/><a>', "</a></g>\n"], "0"],
    ["<svg><foreignObject>", "</foreignObject></svg>", ['<li data-key="', '">', "</li>"], "0"],
    ["<pre>", "</pre>", ['\n<b data-key="', '">', "</b>"], "0"],
  ];

  /** Puts the parts one after the other, with a slot between two texts. */
  const joined = (parts: Array<string | Slot>): Template => {
    const template: Template = { s: [""], slots: [] };
    for (const part of parts) {
      if (typeof part === "string") template.s[template.s.length - 1] += part;
      else {
        template.slots.push(part);
        template.s.push("");
      }
    }
    return template;
  };
  const template = (random: (n: number) => number, depth: number): Template => {
    const parts: Array<string | Slot> = [];
    for (let i = 1 + random(3); i > 0; i--) {
      const kind = random(depth > 0 ? 8 : 3);
      if (kind === 7) {
        // Two branches that end in a tag, or one that opens an element and one that closes it.
        const [a, b, end] = [["<a x", '<a href="/"', " class='c'>x</a>"], ['<a x="1', '<a x="', '2">x</a>'], ["", "<a>", "x"]][random(3)];
        const branch = (html: string): Template => ({ s: [html], slots: [] });
        parts.push({ kind: "if", then: branch(a), or: branch(b) }, end, { kind: "if", then: branch("</a>") });
      } else if (kind >= 5) {
        const [before, after, s, idKey] = LISTS[random(LISTS.length)];
        const inside = random(2) ? template(random, depth - 1) : joined([{ kind: random(9) ? "text" : "html" }]);
        const text = joined([s[1], ...inside.s.flatMap((html, n) => (n ? [inside.slots[n - 1], html] : [html])), s[2]]);
        const row = { s: [s[0], ...text.s], slots: [{ kind: "text" } as Slot, ...text.slots] };
        parts.push(before, { kind: "list", row, idKey, or: random(3) ? undefined : template(random, 0) }, after);
      } else {
        const [before, after] = AROUND[random(random(2) ? 7 : AROUND.length)];
        // An element in a tag would end the tag, and the parser drops a <tr> that comes then.
        const inner = () => (before.startsWith("<i ") ? joined(["a b", { kind: "text" }]) : template(random, depth - 1));
        const slot: Slot =
          kind < 3 ? { kind: random(5) ? "text" : "html" } : { kind: "if", then: inner(), or: random(2) ? inner() : undefined };
        parts.push(before, slot, after);
      }
    }
    return joined(parts);
  };

  class Server {
    private next = 0;
    constructor(private readonly random: (n: number) => number) {}

    private pick<T>(from: T[]): T {
      return from[this.random(from.length)];
    }
    node({ s, slots }: Template): TreeNode {
      return Object.assign({ s: [...s] }, slots.map((slot) => this.value(slot)));
    }
    value(slot: Slot): any {
      if (slot.kind === "text") return this.pick(TEXTS);
      if (slot.kind === "html") return this.pick(HTML);
      if (slot.kind === "if") return this.random(2) ? this.node(slot.then) : slot.or ? this.node(slot.or) : "";
      const rows = Array.from({ length: this.random(5) }, () => this.row(slot));
      if (rows.length === 0) return slot.or ? this.node(slot.or) : { d: [], s: [""] };
      return { d: rows, s: [...slot.row.s], m: { idKey: slot.idKey } };
    }
    private row(slot: List, key = `k${this.next++}`): any {
      const { s: _, ...row } = this.node(slot.row);
      return slot.idKey === "_k" ? { ...row, 0: key, _k: key } : { ...row, 0: key };
    }
    /** A change of a part, as the server sends it. */
    change(node: any, { slots }: Template, from = 0): any {
      const message: any = {};
      slots.forEach((slot, i) => {
        if (i < from || this.random(3) === 0) return;
        const change = this.slotChange(node[i], slot);
        if (change !== undefined) message[i] = change;
      });
      return message;
    }
    private slotChange(old: any, slot: Slot): any {
      if (slot.kind === "text" || slot.kind === "html" || this.random(5) === 0) return this.value(slot);
      if (slot.kind === "if") {
        const same = [slot.then, slot.or].find((t) => t && old?.s && t.s.join("|") === old.s.join("|") && t.slots.length > 0);
        return same ? this.change(old, same) : this.value(slot);
      }
      if (!Array.isArray(old?.d)) return this.value(slot);
      let keys: string[] = old.d.map((row: any) => row[0]);
      const rows = new Map(old.d.map((row: any) => [row[0], row]));
      const changed = new Set<string>();
      const ops: any[] = [];
      const statics = () => (keys.length ? [] : [[...slot.row.s], { idKey: slot.idKey }]);
      for (let n = 1 + this.random(3); n > 0; n--) {
        const key = this.pick(keys);
        const op = this.random(6);
        if (op === 0 && key) {
          ops.push(["r", key]);
          keys = keys.filter((k) => k !== key);
          if (this.random(3) === 0 && keys.length) {
            ops.push(["a", [this.row(slot, key)]]);
            keys.push(key);
            changed.add(key);
          }
        } else if (op === 1 && key && !changed.has(key)) {
          ops.push(["u", key, this.change(rows.get(key), slot.row, 1)]);
          changed.add(key);
        } else if (op === 2 && key) {
          const row = this.row(slot);
          ops.push(["i", key, row]);
          keys.splice(keys.indexOf(key) + 1, 0, row[0]);
          changed.add(row[0]);
        } else if (op === 3 && keys.length > 1) {
          for (let i = keys.length - 1; i > 0; i--) {
            const j = this.random(i + 1);
            [keys[i], keys[j]] = [keys[j], keys[i]];
          }
          ops.push(["o", [...keys]]);
        } else {
          const row = this.row(slot);
          ops.push([op === 4 ? "p" : "a", [row], ...statics()]);
          keys[op === 4 ? "unshift" : "push"](row[0]);
          changed.add(row[0]);
        }
      }
      return ops;
    }
  }

  const SEEDS = Number(process.env.RENDER_SEEDS ?? 120);
  it(`${SEEDS} templates with 8 updates each`, () => {
    const seen = { marks: 0, empty: 0, numbers: 0, plans: 0 };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = generator(seed);
      const page = template(random, 3);
      const server = new Server(random);
      let tree = merge({}, server.node(page)).tree;
      for (let n = 0; n < 8; n++) {
        const message = JSON.parse(JSON.stringify(server.change(tree, page)));
        const { tree: next, lists } = merge(tree, freeze(message));
        freeze(next);
        const problems = check(next, tree, lists);
        if (problems.length) {
          throw new Error(`seed ${seed}, update ${n + 1}\n${JSON.stringify(tree)}\n${JSON.stringify(message)}\n\n${problems.join("\n\n")}`);
        }
        const short = render(next, tree, lists);
        seen.marks += short.slots.length;
        seen.plans += short.lists.length;
        seen.empty += count(short.html, EMPTY);
        seen.numbers += rowsIn(short.html);
        tree = next;
      }
    }
    if (process.env.RENDER_TELL) process.stderr.write(`${JSON.stringify(seen)}\n`);
    for (const number of Object.values(seen)) expect(number).toBeGreaterThan(SEEDS);
  });
});
