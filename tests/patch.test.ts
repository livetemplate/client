/**
 * Patch: the page after each update is the new HTML, and an element that stays keeps
 * what the user and the page did with it.
 */
import { holdAttr, reapplyClientOwnedState, releaseAttr } from "../dom/client-owned-state";
import { merge } from "../state/merge";
import { NeedsAllRows, PageMemory, patch, patchElement } from "../state/patch";
import { fullHTML, render } from "../state/render";
import { NodeKeys } from "../utils/node-key";
import * as read from "../utils/read-node";
import { expectSame, parse, PatchPage } from "./helpers/patch-page";
import { diff, random, RandomPage } from "./helpers/random-page";

const el = (html: string) => ({ s: [html] });
const MODES = [
  ["all rows", false],
  ["without equal rows", true],
] as const;

describe("pairing", () => {
  type Case = [name: string, first: any, update: any, stay: string[]];
  const banner = el(`<div class="banner">B</div>`);
  const toast = el(`<div class="toast">T</div>`);
  const nav = `<div class="nav"><input class="q"></div>`;
  const main = `<div class="main"><textarea class="t"></textarea><i class="deep">x</i></div>`;
  const body = `${nav}\n${main}`;
  const all = [".nav", ".q", ".main", ".t", ".deep"];
  const list = {
    s: [`<li class="r" data-key="`, `"><input class="ri"></li>`],
    d: [{ _k: "1", 0: "1" }, { _k: "2", 0: "2" }],
    m: { idKey: "0" },
  };
  const rows = [".l", ".r", ".ri", ".main", ".q"];
  const withList = { s: ["", `<ul class="l">`, `</ul><div class="main"><input class="q"></div>`], 0: "", 1: list };
  const cases: Case[] = [
    ["a banner appears before them", { s: ["", `\n${body}`], 0: "" }, { 0: banner }, all],
    ["the banner goes", { s: ["", `\n${body}`], 0: banner }, { 0: "" }, all],
    ["a banner appears between them", { s: [nav, main], 0: "" }, { 0: banner }, all],
    ["a banner of a list of messages appears", { s: ["", `\n${body}`], 0: "" },
      { 0: { s: [`<div class="banner">`, `</div><div class="banner">`, `</div>`], 0: "a", 1: "b" } }, all],
    ["one banner goes and another one comes, in two slots", { s: ["", "", `\n${body}`], 0: banner, 1: "" }, { 0: "", 1: toast }, all],
    ["one goes before and one comes after them", { s: ["", `\n${body}\n`, ""], 0: banner, 1: "" }, { 0: "", 1: toast }, all],
    ["a banner appears, and the class of the next element changes",
      { s: ["", `<div class="nav`, `"><input class="q"></div>${main}`], 0: "", 1: "" }, { 0: banner, 1: " on" }, all],
    ["the banner is a <p>, and the next is a <div>", { s: ["", `\n${body}`], 0: "" }, { 0: el(`<p class="banner">B</p>`) }, all],
    ["no whitespace: the banner goes", { s: ["", nav + main], 0: banner }, { 0: "" }, all],
    ["no whitespace: one goes before and one comes after them", { s: ["", nav + main, ""], 0: banner, 1: "" }, { 0: "", 1: toast }, all],
    ["equal siblings without a class: one comes first",
      { s: ["", `<div><input class="q"></div><div><textarea class="t"></textarea></div>`], 0: "" }, { 0: el(`<div>new</div>`) }, [".q", ".t"]],
    ["a new button before a button and a field",
      { s: ["", `<button class="b">Save</button><input class="q">`], 0: "" }, { 0: el(`<button class="n">New</button>`) }, [".b", ".q"]],
    ["a banner before a keyed list and a field", withList, { 0: banner }, rows],
    ["the banner comes and the list gets a row, in one update", withList,
      { 0: banner, 1: [["a", [{ _k: "3", 0: "3" }]]] }, rows],
    ["a banner deep inside: main > section",
      { s: [`<main class="m"><section class="s">`, `${nav}<div class="main"><textarea class="t"></textarea></div></section></main>`], 0: "" },
      { 0: banner }, [".m", ".s", ".nav", ".q", ".main", ".t"]],
    ["a text appears before them", { s: ["<section>", `${nav + main}</section>`], 0: "" }, { 0: "Saved" }, all],
    ["a text goes", { s: ["<section>", `${nav + main}</section>`], 0: "Saved" }, { 0: "" }, all],
    ["if and else: the two branches have the same tag, siblings stay",
      { s: ["", nav], 0: el(`<div class="a"><input class="ia"></div>`) }, { 0: el(`<div class="b"><input class="ib"></div>`) }, [".nav", ".q"]],
  ];

  it.each(cases)("%s", (_name, first, update, stay) => {
    for (const [, skipRows] of MODES) {
      const page = new PatchPage(first, skipRows);
      const before = stay.flatMap((css) => page.all(css));
      const fields = before.filter((e) => e.matches("input,textarea")) as HTMLInputElement[];
      for (const field of fields) field.value = "typed";
      fields[0]?.focus();
      const watch = new MutationObserver(() => {});
      watch.observe(page.root, { childList: true, subtree: true });
      page.send(update);

      const removed = watch.takeRecords().flatMap((r) => Array.from(r.removedNodes));
      expect(before.filter((e) => removed.some((n) => n.contains(e)))).toEqual([]);
      expectSame(stay.flatMap((css) => page.all(css)).filter((e) => before.includes(e)), before);
      expect(fields.map((field) => field.value)).toEqual(fields.map(() => "typed"));
      if (fields[0]) expect(document.activeElement).toBe(fields[0]);
      expectRight(page);
    }
  });
});

describe("random pages", () => {
  const SEEDS = Number(process.env.PATCH_SEEDS ?? 20);

  /** An element of the template, with the rows that it is in. */
  const nameOf = (e: Element): string => {
    let name = e.className;
    for (let p = e.closest("[data-r]"); p; p = p.parentElement?.closest("[data-r]") ?? null) {
      name += `/${p.className}:${p.getAttribute("data-r")}`;
    }
    return name;
  };
  const named = (page: PatchPage) =>
    new Map(page.all("[class]").filter((e) => e.className !== "ext").map((e) => [nameOf(e), e]));

  /** Where the page differs from the new HTML. `held` are the elements that refused, with their HTML. */
  function wrong(
    live: Element,
    want: Element,
    held: Map<Element, string>,
    mayBeOpen: (e: Element) => boolean
  ): string | undefined {
    if (held.has(live)) return held.get(live) === live.outerHTML ? undefined : `${live.outerHTML} changed`;
    const [a, b] = [Array.from(live.childNodes), Array.from(want.childNodes)];
    if (a.length !== b.length) return `${live.innerHTML}\n  and not ${want.innerHTML}`;
    for (let i = 0; i < a.length; i++) {
      if (a[i].nodeName !== b[i].nodeName) return `${live.innerHTML}\n  and not ${want.innerHTML}`;
      if (a[i].nodeType !== 1) {
        if (a[i].nodeValue !== b[i].nodeValue) return `text ${a[i].nodeValue} and not ${b[i].nodeValue}`;
        continue;
      }
      const [x, y] = [a[i] as Element, b[i] as Element];
      const own = x.cloneNode(false) as Element;
      if (mayBeOpen(x)) own.removeAttribute("data-open");
      if (!held.has(x) && !own.isEqualNode(y.cloneNode(false))) {
        return `${(x.cloneNode(false) as Element).outerHTML} and not ${(y.cloneNode(false) as Element).outerHTML}`;
      }
      const inside = wrong(x, y, held, mayBeOpen);
      if (inside) return inside;
    }
    return undefined;
  }

  const rowsOf = (want: Element) =>
    new Map(Array.from(want.querySelectorAll("[data-r]"), (e) => [nameOf(e), e.outerHTML]));

  /** A script of the page marks an element, and moves, adds, removes or wraps one. */
  function script(page: PatchPage, pick: (n: number) => number): string {
    const all = page.all("[class]");
    all[pick(all.length)]?.setAttribute("data-open", "");
    const parents = [page.root, ...page.all("div,section")].filter((e) => !e.closest("[data-r]"));
    const parent = parents[pick(parents.length)];
    const child = parent.children[pick(parent.children.length + 1)] ?? null;
    const x = document.createElement(pick(2) ? "div" : "p");
    if (pick(2)) x.className = "ext";
    x.innerHTML = pick(2) ? "<input>" : "ext";
    const what = pick(4);
    if (what < 2) parent.insertBefore(x, child);
    else if (child && what === 2) {
      child.replaceWith(x);
      x.append(child);
    } else if (child && !child.hasAttribute("data-r")) child.remove();
    else if (child) parent.append(child);
    return `${what} ${child?.outerHTML.slice(0, 60)} in ${parent.className}`;
  }

  /** A script of the page makes a part of the change before the server sends it. */
  function ahead(page: PatchPage, to: any, pick: (n: number) => number): string {
    const now = named(page);
    const next = Array.from(parse(fullHTML(to)).querySelectorAll("div[class],section[class]"));
    const el = next[pick(next.length)];
    const live = el && now.get(nameOf(el));
    if (!live) return "";
    live.innerHTML = el.innerHTML;
    return `ahead in ${nameOf(live)}`;
  }

  const KINDS = ["nothing", "scripts", "ahead", "guards", "focus", "split rows"] as const;
  it.each(KINDS.flatMap((kind) => MODES.map(([mode, skipRows]) => [kind, mode, skipRows] as const)))(
    "are right after each step, with %s, and %s",
    (kind, mode, skipRows) => {
      const total = { updates: 0, stay: 0, lost: 0, left: 0, open: 0, again: 0, refused: 0, blurred: 0 };
      for (let seed = 1; seed <= SEEDS; seed++) {
        const pick = random(seed);
        const source = new RandomPage(pick, kind === "guards", kind === "split rows");
        const page = new PatchPage(source.tree(), skipRows);
        const held = new Map<Element, string>();
        let refuse = false;
        page.hooks.guard = (live) => {
          if (!refuse || !live.hasAttribute("lvt-guard") || pick(2)) return true;
          held.set(live, live.outerHTML);
          return false;
        };
        page.hooks.fields.update = (live, _to, write) => {
          if (refuse && live === document.activeElement) {
            held.set(live, live.outerHTML);
            return false;
          }
          write();
          return true;
        };
        const step = (at: string, change: () => void): void => {
          held.clear();
          const before = named(page);
          const rowsBefore = rowsOf(page.want());
          const watch = new MutationObserver(() => {});
          watch.observe(page.root, { childList: true, subtree: true });
          const active = document.activeElement;
          change();
          total.updates++;
          total.refused += held.size;
          total.open += page.all("[data-open]").length;
          const rowsNow = rowsOf(page.want());
          // What a script wrote on a row stays until the server changes the row.
          const mayBeOpen = (e: Element): boolean => {
            for (let row = e.closest("[data-r]"); skipRows && row; row = row.parentElement!.closest("[data-r]")) {
              const html = rowsNow.get(nameOf(row));
              if (html !== undefined && html === rowsBefore.get(nameOf(row))) return true;
            }
            return false;
          };
          const problem = wrong(page.root, page.want(), held, mayBeOpen);
          if (problem) throw new Error(`${kind}, ${mode}, seed ${seed}, ${at}: ${problem}`);
          expect(page.memory.behind).toBe([...held.keys()].some((e) => e.isConnected));
          if (/lvt\[|lvt\]|data-lvt-(keep|row)/.test(page.root.innerHTML)) throw new Error("a mark is in the page");
          const removed = new Set(watch.takeRecords().flatMap((r) => Array.from(r.removedNodes)));
          for (const [name, e] of named(page)) {
            const was = before.get(name);
            if (!was) continue;
            total.stay++;
            if (was !== e && kind !== "split rows" && e.hasAttribute("data-key")) throw new Error(`${kind}, ${mode}, seed ${seed}, ${at}: ${name} is a new element`);
            if (was !== e) total.lost++;
            else for (let p: Node | null = e; p && p !== page.root; p = p.parentNode) if (removed.has(p)) { total.left++; break; }
          }
          if (active !== document.body && active?.isConnected && active !== document.activeElement) total.blurred++;
        };

        for (let i = 0; i < 12; i++) {
          source.change();
          const to = source.tree();
          const message = diff(page.tree, to);
          if (!message) continue;
          let did = "";
          if (kind === "scripts" && pick(2) === 0) did = script(page, pick);
          if (kind === "ahead") did = ahead(page, to, pick);
          refuse = kind === "guards" || kind === "focus";
          if (kind === "focus") {
            const fields = page.all("input") as HTMLElement[];
            if (fields.length) fields[pick(fields.length)].focus();
          }
          step(`step ${i} ${did}`, () => page.send(message));
        }
        refuse = false;
        step("at the end", () => page.show(page.tree));
        total.again += page.again;
      }
      console.info(`${kind}, ${mode}, ${SEEDS} seeds: ${JSON.stringify(total)}`);
      if (kind === "nothing" || kind === "focus") expect(total).toMatchObject({ lost: 0, blurred: 0 });
      expect(total.again).toBe(0);
    }
  );
});

const ROW = ['<li data-key="', '"><b>', "</b><i>", "</i></li>"];
const item = (k: string, text = `t${k}`, more: any = "") => ({ _k: k, 0: k, 1: text, 2: more });
const listOf = (items: any[], s = ROW, idKey = "0") => ({ s, d: items, m: { idKey } });
const pageOf = (items: any[], s = ROW, idKey = "0") => ({
  s: ["<h1>", "</h1><ul>", "</ul><p>end</p>"],
  0: "1",
  1: listOf(items, s, idKey),
});
const abc = () => [item("a"), item("b"), item("c")];
const keysOf = (page: PatchPage, css = "li") => page.all(css).map((e) => e.getAttribute("data-key")).join("");
const expectRight = (page: PatchPage): void => {
  const want = page.want();
  want.setAttribute("data-lvt-id", "w");
  const templates = (root: Element) => Array.from(root.querySelectorAll("template"), (t) => t.innerHTML);
  expect(templates(page.root)).toEqual(templates(want));
  // Not for the order of the attributes, and for texts that are in two pieces.
  if (!page.root.isEqualNode(want)) expect(page.root.innerHTML).toBe(want.innerHTML);
  expect(page.root.isEqualNode(want)).toBe(true);
};

describe.each(MODES)("an update with %s", (_mode, skipRows) => {
  it("writes nothing for an element that is equal", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const watch = new MutationObserver(() => {});
    watch.observe(page.root, { childList: true, subtree: true, attributes: true, characterData: true });
    page.send({ 1: [["u", "b", { 1: "new" }]] });
    const seen = watch.takeRecords();
    expect(seen).toHaveLength(1);
    expect(seen[0].target).toBe(page.find("[data-key=b] b").firstChild);
    expectRight(page);
  });

  it("asks the rule for the user also about an equal field, and not about one that is ignored", () => {
    const page = new PatchPage(
      { s: ["<p>", `</p><form><input class="a"><div lvt-ignore><input class="b"></div></form><details><input class="c"></details>`], 0: "1" },
      skipRows
    );
    const asked: string[] = [];
    page.hooks.fields.update = (live, _to, write) => {
      asked.push(live.className || live.localName);
      write();
      return true;
    };
    page.send({ 0: "2" });
    expect(asked).toEqual(["a", "details", "c"]);
  });

  it("asks what the client owns also for an equal element, one time", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const b = page.find("[data-key=b]");
    const own: Element[] = [];
    page.hooks.owned = () => [page.find("h1"), page.find("ul")];
    page.hooks.own = (live) => own.push(live);
    page.send({ 1: [["u", "b", { 1: "new" }]] });
    expect(own.filter((e) => e === page.find("h1"))).toHaveLength(1);
    expect(own.filter((e) => e === b)).toHaveLength(1);
    expect(new Set(own).size).toBe(own.length);
  });

  it("asks the rule for the user about a field in a row that did not change", () => {
    const S = ['<li data-key="', '"><input type="checkbox">', "</li>"];
    const page = new PatchPage(pageOf(abc(), S), skipRows);
    const box = page.find<HTMLInputElement>("[data-key=b] input");
    box.checked = true;
    page.hooks.owned = () => [box];
    const asked = jest.fn((live: Element, _to: Element, write: () => void) => {
      write();
      (live as HTMLInputElement).checked = live.hasAttribute("checked");
      return true;
    });
    page.hooks.fields.update = asked;
    page.send({ 0: "2" });
    expect(asked.mock.calls.map(([live]) => live)).toContain(box);
    expect(box.checked).toBe(false);
    expect(asked).toHaveBeenCalledTimes(skipRows ? 1 : 3);
  });

  it("is right when a script made the change of the server already", () => {
    const page = new PatchPage(
      { s: ["<section>", "<p>s</p>", "</section>"], 0: el("<p>x</p>"), 1: "" },
      skipRows
    );
    const section = page.find("section");
    section.firstElementChild!.remove();
    section.insertAdjacentHTML("beforeend", "<p>y</p>");
    page.send({ 0: "", 1: el("<p>y</p>") });
    expectRight(page);
  });

  it("compares what is in a <template>", () => {
    const page = new PatchPage({ s: ["<div><template><b>", "</b></template></div>"], 0: "1" }, skipRows);
    const template = page.find<HTMLTemplateElement>("template");
    page.send({ 0: "2" });
    expect(page.find("template")).toBe(template);
    expect(template.innerHTML).toBe("<b>2</b>");
  });

  it("leaves a shadow root, and does not put its <template> in the page", () => {
    const page = new PatchPage({ s: ["<x-a>", "<b>", "</b></x-a>"], 0: "", 1: "1" }, skipRows);
    const host = page.find("x-a");
    const inside = host.attachShadow({ mode: "open" });
    inside.innerHTML = "<slot></slot>";
    page.send({ 0: el('<template shadowrootmode="open"><i></i></template>'), 1: "2" });
    expect(host.innerHTML).toBe("<b>2</b>");
    expect(inside.innerHTML).toBe("<slot></slot>");
  });

  it("compares the text of a <noscript> with the elements of a parser without scripts", () => {
    const page = new PatchPage({ s: ["<noscript><b>", "</b></noscript>"], 0: "1" }, skipRows);
    const noscript = page.find("noscript");
    noscript.textContent = "<b>1</b>";
    const text = noscript.firstChild;
    page.show(page.tree);
    expect(noscript.firstChild).toBe(text);
    page.send({ 0: "2" });
    expect(noscript.childNodes).toHaveLength(1);
    expect(noscript.textContent).toBe("<b>2</b>");
  });

  it("leaves an element with lvt-ignore, and it is not behind", () => {
    const page = new PatchPage({ s: ["<div lvt-ignore>", "</div><p>", "</p>"], 0: "1", 1: "1" }, skipRows);
    page.send({ 0: "2", 1: "2" });
    expect(page.root.textContent).toBe("12");
    expect(page.memory.behind).toBe(false);
    page.find("div").removeAttribute("lvt-ignore");
    page.send({ 1: "3" });
    expect(page.root.textContent).toBe("23");
  });

  it("does not take a row for known after its list was ignored", () => {
    const page = new PatchPage({ s: ["<ul lvt-ignore>", "</ul>"], 0: listOf(abc()) }, skipRows);
    page.send({ 0: [["u", "b", { 1: "new" }]] });
    page.find("ul").removeAttribute("lvt-ignore");
    page.send({ 0: [["u", "a", { 1: "A" }]] });
    page.find("ul").setAttribute("lvt-ignore", "");
    expectRightText(page, "Anewtc");
  });

  const expectRightText = (page: PatchPage, text: string) => expect(page.root.textContent).toBe(text);

  describe("an element that refuses", () => {
    const S = ['<li lvt-guard data-key="', '"><b>', '</b><input value="', '"><div popover>', "</div><select><option value=1", ">1</option><option value=2", ">2</option></select></li>"];
    const row = (k: string, over: any = {}) => ({ _k: k, 0: k, 1: "t", 2: "v", 3: "p", 4: " selected", 5: "", ...over });
    const reasons: [string, any, (page: PatchPage, no: boolean) => void][] = [
      ["a field with the focus", { 2: "V" }, refuseField("input")],
      ["an open popover", { 3: "P" }, refuseField("[popover]")],
      ["a guard", { 1: "T" }, (page, no) => (page.hooks.guard = (live) => !(no && live.getAttribute("data-key") === "b"))],
      ["a select with the focus", { 4: "", 5: " selected" }, refuseField("select")],
    ];
    function refuseField(css: string) {
      return (page: PatchPage, no: boolean) => {
        const field = page.find(`[data-key=b] ${css}`);
        page.hooks.fields.update = (live, _to, write) => {
          if (no && live === field) return false;
          write();
          return true;
        };
      };
    }
    const next: [string, (page: PatchPage) => void][] = [
      ["a text beside it", (page) => page.send({ 0: "2" })],
      ["another row", (page) => page.send({ 1: [["u", "a", { 1: "new" }]] })],
      ["the full page", (page) => page.send(page.tree)],
      ["the same tree", (page) => page.show(page.tree)],
      ["a sort", (page) => page.send({ 1: [["o", ["c", "b", "a"]]] })],
    ];
    it.each(reasons.flatMap(([why, change, refuse]) => next.map(([what, send]) => [why, what, change, refuse, send] as const)))(
      "for %s gets the update after it, with %s",
      (_why, _what, change, refuse, send) => {
        const page = new PatchPage(pageOf([row("a"), row("b"), row("c")], S), skipRows);
        const b = page.find("[data-key=b]");
        const before = b.innerHTML;
        refuse(page, true);
        page.send({ 1: [["u", "b", change]] });
        expect(b.innerHTML).toBe(before);
        expect(page.memory.behind).toBe(true);
        refuse(page, false);
        send(page);
        expectRight(page);
        expect(page.find("[data-key=b]")).toBe(b);
        expect(page.memory.behind).toBe(false);
      }
    );

    it("makes each row around it unknown", () => {
      const inner = (text: string) => listOf([item("x", text)], ['<li data-key="', '" lvt-guard><b>', "</b><i>", "</i></li>"]);
      const outer = ['<li data-key="', '"><b>', "</b><ul>", "</ul></li>"];
      const page = new PatchPage(pageOf([item("a", "a", inner("1")), item("b", "b", inner("1"))], outer), skipRows);
      let no = true;
      page.hooks.guard = (live) => !(no && live.getAttribute("data-key") === "x");
      page.send({ 1: [["u", "a", { 2: [["u", "x", { 1: "2" }]] }]] });
      expect(page.find("[data-key=a] [data-key=x] b").textContent).toBe("1");
      no = false;
      page.send({ 0: "2" });
      expectRight(page);
    });

    it("keeps its list, and the list is right after it", () => {
      const s = ["<h1>", "</h1><ul lvt-guard>", "</ul>"];
      const page = new PatchPage({ s, 0: "1", 1: listOf(abc()) }, skipRows);
      const [a, b] = page.all("li");
      const asked: string[] = [];
      let no = true;
      page.hooks.guard = (live, to) => {
        if (!live.hasAttribute("lvt-guard")) return true;
        asked.push(to().outerHTML);
        return !no;
      };
      page.send({ 1: [["r", "c"], ["u", "b", { 1: "new" }], ["a", [item("d")]]] });
      expect(asked).toEqual([page.want().querySelector("ul")!.outerHTML]);
      expect(keysOf(page)).toBe("abc");
      page.send({ 1: [["r", "d"]] });
      no = false;
      page.send({ 0: "2" });
      expectRight(page);
      expectSame(page.all("li"), [a, b]);
    });
  });

  it("gives a new row with data-key a new element, and not the one of a row that went", () => {
    const S = ['<li data-key="', '"><input value="', '">', "</li>"];
    const page = new PatchPage(pageOf(abc(), S), skipRows);
    const [a, b, c] = page.all("li");
    page.send({ 1: [["r", "a"], ["p", [item("z")]]] });
    expectSame(page.all("li").slice(1), [b, c]);
    expect(page.find("li")).not.toBe(a);
    expectRight(page);
  });

  it("gives a row whose key comes from its content the element of the row that went", () => {
    const S = ["<li><input>", "</li>"];
    const row = (k: string, text: string) => ({ _k: k, 0: text });
    const page = new PatchPage(pageOf([row("h1", "one"), row("h2", "two")], S, "_k"), skipRows);
    page.send({ 0: "2" });
    const before = page.all("li");
    page.find<HTMLInputElement>("input").value = "typed";
    page.send({ 1: [["r", "h1"], ["p", [row("h9", "one!")]]] });
    expectSame(page.all("li"), before);
    expect(page.find<HTMLInputElement>("input").value).toBe("typed");
    expectRight(page);
  });

  it("does not give a list of links the cards of another list with the same keys", () => {
    const cards = listOf(abc(), ['<li class="card" data-key="', '"><input value="', '">', "</li>"]);
    const links = listOf(abc(), ['<li class="link" data-key="', '"><a>', "</a>", "</li>"]);
    const page = new PatchPage({ s: ["<ul>", "", "</ul>"], 0: "", 1: cards }, skipRows);
    const before = page.all(".card");
    (before[1].querySelector("input") as HTMLInputElement).value = "typed";
    page.send({ 0: links });
    expectSame(page.all(".card"), before);
    page.send({ 0: [["r", "b"]] });
    expectSame(page.all(".card"), before);
    page.send({ 0: "" });
    expectSame(page.all(".card"), before);
    expect((before[1].querySelector("input") as HTMLInputElement).value).toBe("typed");
    expectRight(page);
  });

  it("moves an element with a key to another parent, with its focus partner in it", () => {
    const S = ['<li data-key="', '"><input value="', '">', "</li>"];
    const page = new PatchPage(
      { s: ["<ul class=todo>", "</ul><ul class=done>", "</ul>"], 0: listOf(abc(), S), 1: listOf([item("x")], S) },
      skipRows
    );
    const b = page.find("[data-key=b]");
    b.querySelector("input")!.value = "typed";
    page.send({ 0: [["r", "b"]], 1: [["a", [item("b", "new")]]] });
    expect(page.find(".done [data-key=b]")).toBe(b);
    expect(b.querySelector("input")!.getAttribute("value")).toBe("new");
    expectRight(page);
    page.send({ 1: [["u", "x", { 1: "X" }]] });
    expectRight(page);
  });

  it("turns an element and the one in it inside out", () => {
    const inside = (a: string, b: string) => el(`<div data-key="${a}"><div data-key="${b}"><input></div></div>`);
    const page = new PatchPage({ s: ["<main>", "</main>"], 0: inside("a", "b") }, skipRows);
    const [a, b] = [page.find("[data-key=a]"), page.find("[data-key=b]")];
    page.send({ 0: inside("b", "a") });
    expectSame([page.find("[data-key=a]"), page.find("[data-key=b]")], [a, b]);
    expectRight(page);
  });

  it("puts a row back that a script moved, and takes out one that it added", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const [a, b, c] = page.all("li");
    page.send({ 0: "2" });
    page.find("ul").append(a);
    const stranger = document.createElement("li");
    stranger.setAttribute("data-key", "z");
    b.after(stranger);
    page.send({ 0: "3" });
    expectSame(page.all("li"), [a, b, c]);
    expectRight(page);
  });

  it("writes a row that a script removed, and keeps the typed text", () => {
    const f = el('<input data-key="note">');
    const page = new PatchPage(
      { s: ["<section>", "</section><aside>", "</aside><ul>", "</ul>"], 0: f, 1: "", 2: listOf(abc()) },
      skipRows
    );
    const field = page.find<HTMLInputElement>("input");
    field.value = "typed";
    page.find("[data-key=b]").remove();
    page.send({ 0: "", 1: f, 2: [["a", [item("d")]]] });
    expect(page.find("aside input")).toBe(field);
    expect(field.value).toBe("typed");
    expect(page.again).toBe(0);
    expectRight(page);
  });

  it("keeps the page as it was when a question throws", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const before = page.root.innerHTML;
    page.hooks.guard = (live) => {
      if (live.localName === "ul") throw new Error("no");
      return true;
    };
    expect(() => page.send({ 0: "2", 1: [["u", "a", { 1: "new" }]] })).toThrow("no");
    expect(page.root.innerHTML).toBe(before);
  });

  it("goes on when a script of the page takes elements away during the change", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    page.hooks.before = (live) => {
      if (live.localName === "h1") page.find("ul").remove();
      if (live.getAttribute("data-key") === "a") page.find("[data-key=b]")?.remove();
    };
    page.send({ 0: "2", 1: [["u", "a", { 1: "new" }], ["o", ["c", "b", "a"]]] });
    page.hooks.before = () => {};
    page.show(page.tree);
    expectRight(page);
  });

  describe("after an error", () => {
    const breakAt = (page: PatchPage, name: "before" | "guard", css: string): void => {
      const { hooks } = page;
      const go = hooks[name] as (...args: any[]) => any;
      (hooks as any)[name] = (live: Element, to: any) => {
        if (!live.matches(css)) return go(live, to);
        (hooks as any)[name] = go;
        throw new Error("stop");
      };
    };

    it.each(["before", "guard"] as const)("in %s, the next update repairs the page, also for an element that refused", (name) => {
      const page = new PatchPage(pageOf(abc()), skipRows);
      let no = "a";
      page.hooks.guard = (live) => live.getAttribute("data-key") !== no;
      page.send({ 1: [["u", "a", { 1: "new" }]] });
      no = "";
      breakAt(page, name, name === "before" ? "h1" : "[data-key=b]");
      expect(() => page.send({ 0: "2", 1: [["u", "b", { 1: "new" }]] })).toThrow("stop");
      expect(page.memory.behind).toBe(true);
      page.send({ 0: "2" });
      expectRight(page);
      expect(page.memory.behind).toBe(false);
    });

    it("the next update writes the rows that the page has only in part", () => {
      const page = new PatchPage(pageOf(abc()), skipRows);
      page.send({ 0: "2" });
      const rows = page.all("li");
      breakAt(page, "before", "[data-key=b]");
      expect(() => page.send({ 1: [["u", "a", { 1: "A" }], ["u", "b", { 1: "B" }], ["o", ["c", "b", "a"]]] })).toThrow("stop");
      page.send({ 0: "3" });
      expectRight(page);
      expectSame(page.all("li"), rows);
    });
  });

  it("does not start an update in another one, and the page is right after the next one", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const inner: unknown[] = [];
    page.hooks.before = (live) => {
      if (live.localName !== "b" || inner.length > 0) return;
      const before = page.root.innerHTML;
      try {
        page.send({ 0: "3", 1: [["u", "b", { 1: "3" }], ["a", [item("d")]]] });
      } catch (err) {
        inner.push(err);
      }
      expect(page.root.innerHTML).toBe(before);
    };
    page.send({ 0: "2", 1: [["u", "a", { 1: "2" }], ["u", "b", { 1: "2" }], ["o", ["c", "b", "a"]]] });
    expect(inner).toEqual([new Error("an update came while another one changes the page")]);
    expectRight(page);
    page.send({ 0: "3", 1: [["u", "b", { 1: "3" }], ["a", [item("d")]]] });
    expectRight(page);
  });

  describe("a page script that takes part in the change", () => {
    beforeAll(() => {
      const define = (name: string, connected: (el: HTMLElement) => void) =>
        customElements.get(name) ??
        customElements.define(name, class extends HTMLElement { connectedCallback() { connected(this); } });
      define("x-toast", (e) => e.remove());
      define("x-portal", (e) => e.parentNode !== document.body && document.body.append(e));
      define("x-first", (e) => e.parentNode!.firstChild !== e && e.parentNode!.prepend(e));
      define("x-wrap", (e) => {
        if (e.parentElement!.className === "wrap") return;
        const wrap = document.createElement("div");
        wrap.className = "wrap";
        e.replaceWith(wrap);
        wrap.append(e);
      });
    });

    it.each([
      ["x-toast", ""],
      ["x-portal", ""],
      ["x-wrap", '<div class="wrap"><x-wrap></x-wrap></div>'],
    ])("a new <%s> changes nothing beside it", (name, left) => {
      const s = ["<main> a ", " b ", "<i></i>", "", " c", "<b></b></main>"];
      const tree = { s, 0: "", 1: "", 2: "1", 3: listOf(abc()), 4: "" };
      const page = new PatchPage(tree, skipRows);
      const [a] = page.all("li");
      page.send({ 0: el(`<${name}></${name}>`), 1: el("<p>new</p>"), 2: "2", 3: [["p", [item("n")]]], 4: el("<u></u>") });
      const want = (html: string) => fullHTML({ ...page.tree, 0: html });
      page.root.normalize();
      expect(page.root.innerHTML).toBe(want(left));
      expect(page.all("li")[1]).toBe(a);
      page.send({ 0: "", 2: "3" });
      page.root.normalize();
      expect(page.root.innerHTML).toBe(want(""));
      document.querySelectorAll("body > x-portal").forEach((e) => e.remove());
    });

    it("an element that goes to another place takes no text between the rows away", () => {
      const S = ['\n<li data-key="', '">', "", "</li>"];
      const page = new PatchPage({ s: ["<ul>", "", "\n</ul>"], 0: listOf(abc(), S), 1: "" }, skipRows);
      page.send({ 1: el("<x-first></x-first>") });
      expect(page.find("ul").innerHTML).toContain(fullHTML(listOf(abc(), S)));
    });

    /** Chrome sends `blur` during the call, and throws if a handler takes the node out first. */
    const blurs = (css: string, onBlur: () => void): (() => void) => {
      const { removeChild } = Node.prototype;
      Node.prototype.removeChild = function <T extends Node>(this: Node, n: T): T {
        if ((n as unknown as Element).matches?.(css)) onBlur();
        if (n.parentNode !== this) throw new DOMException("moved in a blur event handler", "NotFoundError");
        return removeChild.call(this, n) as T;
      };
      return () => void (Node.prototype.removeChild = removeChild);
    };

    it("a blur handler takes an element out that goes: the others go too", () => {
      const page = new PatchPage(pageOf(abc()), skipRows);
      const [a, b] = page.all("li");
      const removed: Element[] = [];
      page.hooks.removed = (e) => removed.push(e);
      const undo = blurs("[data-key=a]", () => a.parentNode?.replaceChildren(...page.all("li").filter((e) => e !== a)));
      try {
        page.send({ 1: [["r", "a"], ["r", "b"]] });
      } finally {
        undo();
      }
      expect(keysOf(page)).toBe("c");
      expectSame(removed, [a, b]);
    });
  });

  it("sets the open <details> of a group that came while another one went", () => {
    const { insertBefore } = read;
    // Chrome closes a new one if another one of its group is open.
    const insert = jest.spyOn(read, "insertBefore").mockImplementation((parent, n, before) => {
      const open = document.querySelector("details[name=g][open]");
      insertBefore(parent, n, before);
      if (open && read.isElement(n) && n.isConnected) n.removeAttribute("open");
      return n;
    });
    const S = ['<details name="g" open data-key="', '">', "", "</details>"];
    const page = new PatchPage({ s: ["<main>", "</main>"], 0: listOf([item("a")], S) }, skipRows);
    page.send({ 0: [["r", "a"], ["a", [item("b")]]] });
    insert.mockRestore();
    expectRight(page);
  });

  it("keeps the choice in a group of radio buttons that moves into a new element", () => {
    const connected: Element[] = [];
    customElements.get("x-seen") ??
      customElements.define("x-seen", class extends HTMLElement { connectedCallback() { connected.push(this); } });
    const form = '<div data-key="f"><input type="radio" name="g" value="a"><input type="radio" name="g" value="b" checked=""><x-seen></x-seen></div>';
    const page = new PatchPage({ s: ["", ""], 0: el(`<main>${form}</main>`) }, skipRows);
    const [a, b] = page.all("input") as HTMLInputElement[];
    const seen = page.find("x-seen");
    a.checked = true;
    const asked: boolean[] = [];
    page.hooks.fields.update = (live, _to, write) => {
      asked.push((live as HTMLInputElement).checked);
      write();
      return true;
    };
    connected.length = 0;
    page.send({ 0: el(`<section><i>t</i>${form} text</section>`) });
    expectSame(page.all("input"), [a, b]);
    expect(asked).toEqual([true, false]);
    expect([a.checked, b.checked]).toEqual([true, false]);
    expect(connected.every((e) => e === seen)).toBe(true);
    expectRight(page);
  });

  it("does not take a row of another list with the same key for the right one", () => {
    const S = (name: string) => [`<li class="${name}" data-key="`, '">', "", "</li>"];
    const two = (a: any[], b: any[]) => ({ s: ["<ul>", "", "</ul><p>", "</p>"], 0: listOf(a, S("A")), 1: listOf(b, S("B")), 2: "1" });
    const page = new PatchPage(two(abc(), abc()), skipRows);
    page.all("li")[1].remove();
    page.send({ 0: [["a", [item("d")]]], 1: "" });
    expectRight(page);

    const swapped = new PatchPage(two([item("a", "1")], [item("a", "2")]), skipRows);
    swapped.find("ul").append(swapped.find("li"));
    swapped.send({ 2: "2" });
    expectRight(swapped);

    const twins = new PatchPage(pageOf([item("a", "1"), item("a", "2")]), skipRows);
    twins.find("ul").append(twins.find("li"));
    twins.send({ 0: "2" });
    expectRight(twins);
  });

  it("writes the texts between the rows again after a script moved some", () => {
    const S = ['a &gt; b &lt; <li data-key="', '">', "", "</li> c &gt; d"];
    for (let seed = 1; seed <= 300; seed++) {
      let state = seed * 7919;
      const below = (n: number): number => (state = (state * 48271) % 2147483647) % n;
      const page = new PatchPage(pageOf([...abc(), item("d")], S), skipRows);
      if (below(2)) page.send({ 0: "2" });
      const ul = page.find("ul");
      for (let moves = below(3); moves >= 0; moves--) {
        ul.insertBefore(ul.children[below(4)], ul.childNodes[below(ul.childNodes.length + 1)] ?? null);
      }
      page.send({ 0: "3" });
      expectRight(page);
    }
  });

  it("writes the text before the next row in a row without an end tag", () => {
    const S = ['\n  <li data-key="', '">', "", "\n"];
    const page = new PatchPage({ s: ["<h1>", "</h1><ul>", "\n</ul>"], 0: "1", 1: listOf(abc(), S) }, skipRows);
    let no = true;
    page.hooks.guard = (live) => !(no && live.localName === "ul");
    page.send({ 1: [["a", [item("d")]]] });
    no = false;
    page.send({ 0: "2" });
    expectRight(page);
  });

  it("keeps the rows after an {{if}} with a <tr> without end tags", () => {
    const page = new PatchPage({ s: ["<table>", "<tr class='y'><td><input></td></tr><tr class='z'><td><input></td></tr></table>"], 0: "" }, skipRows);
    const fields = page.all("input");
    page.send({ 0: el("<tr><td>x") });
    expectRight(page);
    expectSame(page.all("input"), fields);
  });

  it("never parses old rows in the shown document, where their images load again", () => {
    const rows = [item("a"), item("b")];
    const page = new PatchPage(pageOf(rows, ['<li><img src="', '">', "", "</li>"], "_k"), skipRows);
    page.find("ul").append(document.createElement("li"));
    const parse = jest.spyOn(read, "parseIn");
    page.send({ 0: "2" });
    const documents = parse.mock.calls.map(([e]) => e.ownerDocument);
    parse.mockRestore();
    if (skipRows) expect(documents.length).toBeGreaterThan(0);
    expect(documents).not.toContain(document);
    expectRight(page);
  });

  it("tells the tops of the parts that came and went, one time each", () => {
    const page = new PatchPage(pageOf(abc()), skipRows);
    const [a] = page.all("li");
    const seen: string[] = [];
    page.hooks.added = (e) => seen.push(`+${e.getAttribute("data-key")}${e.isConnected}`);
    page.hooks.removed = (e) => seen.push(`-${e.getAttribute("data-key")}${e === a}`);
    page.send({ 1: [["r", "a"], ["a", [item("d"), item("e")]]] });
    expect(seen).toEqual(["+dtrue", "+etrue", "-atrue"]);
  });

  describe("special places", () => {
    const steps = (name: string, first: any, messages: any[], stay: string[]) =>
      it(name, () => {
        const page = new PatchPage(first, skipRows);
        const before = stay.map((css) => page.find(css));
        for (const message of messages) {
          page.send(message);
          expectRight(page);
          expectSame(stay.map((css) => page.find(css)), before);
        }
      });
    const tr = (...ks: string[]) => listOf(ks.map((k) => item(k)), ['<tr data-key="', '"><td>', "", "</td></tr>"]);
    const li = (...ks: string[]) => listOf(ks.map((k) => item(k)), ['<li data-key="', '">', "", ""]);
    steps("a table without a <tbody> in the HTML", { s: ["<table>\n", "", "\n</table><p class='z'></p>"], 0: "", 1: tr("a", "b") }, [
      { 0: el("<tr class='h'><td>h</td></tr>") }, { 0: "" }, { 1: [["r", "a"]] }, { 1: [["r", "b"]] }, { 1: tr("c") }, { 1: tr("d", "e") },
    ], [".z", "table"]);
    steps("a list that becomes empty in a <tbody> of the HTML", { s: ["<table><tbody>", "</tbody></table>"], 0: tr("a") }, [
      { 0: [["r", "a"]] }, { 0: tr("b") },
    ], ["table", "tbody"]);
    const none = { d: [], s: [""] };
    const table = ["<table>", "", "</table>"];
    steps("a <caption> comes when the rows go", { s: table, 0: "", 1: tr("a", "b") }, [
      { 0: el("<caption>c</caption>"), 1: none }, { 0: "", 1: tr("c") },
    ], ["table"]);
    steps("a <thead> comes when the rows go", { s: table, 0: "", 1: tr("a", "b") }, [
      { 0: el("<thead><tr><th>h</th></tr></thead>"), 1: none }, { 1: tr("c") },
    ], ["table"]);
    steps("a <div> that leaves the table comes when the rows go", { s: table, 0: "", 1: tr("a", "b") }, [{ 0: el("<div>x</div>"), 1: none }], []);
    steps("two lists in the <tbody> of the HTML become empty",
      { s: ["<table><tbody class='x' title='</table>'>", "", "</tbody></table>"], 0: tr("a", "b"), 1: tr("a", "b") },
      [{ 0: none, 1: none }, { 1: tr("c") }], ["tbody"]);
    steps("rows with an element that leaves the table",
      { s: ["<table>", "</table>"], 0: listOf(abc(), ['<tr data-key="', '"><div>q</div><td>', "", "</td></tr>"]) },
      [{ 0: [["u", "b", { 1: "new" }]] }, { 0: [["r", "a"]] }], ["table"]);
    steps("rows of a form around a <tr>",
      { s: ["<table>", "</table>"], 0: listOf(abc(), ['<form data-key="', '"><tr><td>', "", "</td></tr></form>"]) },
      [{ 0: [["u", "b", { 1: "new" }]] }], ["table"]);
    for (const tag of ["p", "span"]) {
      steps(`a <foreignObject> with an open <${tag}>`,
        { s: ["<svg>", "</svg><p>z</p>"], 0: listOf(abc(), ['<foreignObject data-key="', `"><${tag}>`, "", "</foreignObject>"]) },
        [{ 0: [["u", "b", { 1: "new" }]] }], ["svg"]);
    }
    steps("a slot before a line break of a <pre>", { s: ["<pre>", "\nline</pre>"], 0: el("<b>x</b>") }, [{ 0: "" }, { 0: el("<b>y</b>") }, { 0: "" }], ["pre"]);
    steps("a slot before a value with a line break in a <pre>", { s: ["<pre>", "", "</pre>"], 0: el("<b>x</b>"), 1: "\na" }, [{ 0: "" }], ["pre"]);
    steps("a list before a line break of a <pre> becomes empty",
      { s: ["<pre>", "\nline</pre>"], 0: listOf(abc(), ['<b data-key="', '">', "", "</b>"]) }, [{ 0: none }], ["pre"]);
    steps("a slot that ends in an open character", { s: ["<div>", "", "</div>"], 0: "", 1: el("; <b></b>") }, [{ 0: el("a &notin") }], ["div", "b"]);
    steps("rows without an end tag, and a text after them", { s: ["<ul>", "", "</ul><input class='y'>"], 0: li("a", "b"), 1: "t1" }, [
      { 1: "t2" }, { 0: [["a", [item("c")]]] }, { 1: "t3" }, { 0: [["o", ["c", "b", "a"]]], 1: "t4" }, { 0: [["r", "a"]] }, { 1: "" },
    ], [".y"]);
    steps("svg", { s: ["<svg>", "", "</svg>"], 0: "", 1: listOf(abc(), ['<g data-key="', '"><text>', "", "</text></g>"]) }, [
      { 0: el("<g></g>") }, { 1: [["a", [item("d")]], ["o", ["d", "a", "b", "c"]]] }, { 0: "" },
    ], ["svg", "[data-key=a]"]);
    steps("a select", { s: ["<select>", "<option class='x' value='1'>1</option><option class='y'>2</option></select>"], 0: "" }, [
      { 0: el("<option value='0'>0</option>") }, { 0: "" },
    ], ["select", ".x", ".y"]);
    steps("a branch that ends in a tag", { s: ["<main>", ' class="c">', "</a><p>", "</p></main>"], 0: el('<a href="/x"'), 1: "f", 2: "t" }, [
      { 0: el("<a"), 2: "t2" }, { 0: el('<a href="/y"') },
    ], ["main", "a", "p"]);
    steps("a branch in a value, a comment and raw text",
      { s: ['<p title="', '">', "</p><!--", "--><textarea>", "</textarea>"], 0: el("<b>"), 1: "t", 2: el("<i>"), 3: el("<u>") },
      [{ 0: "", 1: "t2" }, { 2: "", 3: "" }, { 0: el("<b>"), 2: el("<i>"), 3: "x" }], ["p", "textarea"]);
    steps("an if opens an element and another one closes it", { s: ["", "<b class='x'>x</b>", "<input class='y'>"], 0: "", 1: "" }, [
      { 0: el("<div class='w'>"), 1: el("</div>") }, { 0: "", 1: "" },
    ], [".y"]);
    steps("a <p> that the parser closes", { s: ["<p class='x'>t", "</p><input class='y'>"], 0: "" }, [
      { 0: el("<ul><li>1</li></ul>") }, { 0: "" },
    ], [".x", ".y"]);
    steps("rows that the parser splits",
      { s: ["<main>", "<input class='y'></main>"], 0: listOf(abc(), ["<p data-key='", "'><div>", "</div>", "</p>"]) },
      [{ 0: [["a", [item("d")]]] }, { 0: [["r", "a"]] }, { 0: [["u", "b", { 1: "new" }]] }], [".y"]);
    steps("noscript", { s: ["<noscript>", "</noscript><input class='y'>"], 0: "" }, [{ 0: el("<b>x</b>") }, { 0: "" }], [".y", "noscript"]);
    steps("a value with HTML", { s: ["", "<div class='y'><input></div>"], 0: "<div>a</div>" }, [
      { 0: "<div>a</div><div>b</div>" }, { 0: "text" }, { 0: "<div>c</div>" },
    ], [".y", "input"]);
    steps("an attribute name that setAttribute refuses", { s: ["<b ", ">x</b>"], 0: "" }, [{ 0: "@click='y'" }, { 0: "@click='z' [a]" }], ["b"]);
    steps("rows without a key", { s: ["<dl>", "</dl>"], 0: listOf([item("a"), item("b")], ["<dt data-r='", "'>", "</dt><dd>", "</dd>"], "_k") }, [
      { 0: [["u", "a", { 1: "new" }]] }, { 0: [["a", [item("c")]]] }, { 0: [["r", "a"]] },
    ], ["dl"]);
  });
});

describe("the work", () => {
  const S = ['<li data-key="', '"><form><input name="n" value="', '"></form><i>', "</i></li>"];
  const many = (n: number) => pageOf(Array.from({ length: n }, (_, i) => item(`k${i}`)), S);

  /** The length of the longest part that is in order already. */
  function longest(order: number[]): number {
    const tails: number[] = [];
    for (const v of order) {
      const at = tails.findIndex((t) => t > v);
      tails[at < 0 ? tails.length : at] = v;
    }
    return tails.length;
  }

  it.each([null, 700])("a sort of 1,000 rows moves as few as possible, and asks for the focus one time (%s)", (focus) => {
    const page = new PatchPage(many(1000));
    page.send({ 0: "2" });
    const before = page.all("li");
    const input = focus === null ? null : before[focus].querySelector("input")!;
    input?.focus();
    const pick = random(7);
    const order = Array.from({ length: 1000 }, (_, i) => i).sort((a, b) => ((a * 7919) % 1000) - ((b * 7919) % 1000) || pick(3) - 1);

    const active = jest.spyOn(document, "activeElement", "get");
    const watch = new MutationObserver(() => {});
    watch.observe(page.find("ul"), { childList: true });
    page.send({ 1: [["o", order.map((i) => `k${i}`)]] });
    expect(active).toHaveBeenCalledTimes(1);
    active.mockRestore();

    const moved = watch.takeRecords().filter((r) => r.addedNodes.length > 0).length;
    const at = focus === null ? -1 : order.indexOf(focus);
    const around = order.filter((v, i) => i === at || i < at === v < focus!);
    expect(moved).toBe(1000 - longest(focus === null ? order : around));
    expectSame(page.all("li"), order.map((i) => before[i]));
    if (input) expect(document.activeElement).toBe(input);
    expectRight(page);
  });

  it("does not move a row with an <iframe> if another one can move", () => {
    const page = new PatchPage(pageOf([item("a"), item("b"), item("c"), item("d", "d", el("<iframe></iframe>"))]));
    const d = page.find("[data-key=d]");
    const watch = new MutationObserver(() => {});
    watch.observe(page.find("ul"), { childList: true });
    page.send({ 1: [["o", ["d", "a", "b", "c"]]] });
    const moved = watch.takeRecords().flatMap((r) => Array.from(r.removedNodes));
    expect(moved).toHaveLength(3);
    expect(moved).not.toContain(d);
    expectRight(page);
  });

  describe("grows with the page, and not faster:", () => {
    const some = (n: number, row: (i: number) => any) => listOf(Array.from({ length: n }, (_, i) => ({ _k: `k${i}`, 0: `k${i}`, ...row(i) })), ['<div data-key="', '">', "", "</div>"]);
    const changeAll = (n: number, change: (i: number) => any) => Array.from({ length: n }, (_, i) => ["u", `k${i}`, change(i)]);
    /** The work for `n` rows, and for two times as many. */
    const grows = (work: (n: number) => number): number => work(400) / work(200);

    it("fields that move to another parent", () => {
      const calls = (n: number): number => {
        const form = Array.from({ length: n }, (_, i) => `<p><input name="f${i}"></p>`).join("");
        const page = new PatchPage({ s: ["", ""], 0: el(`<main>${form}</main>`) });
        const fields = page.all("input");
        const find = jest.spyOn(read, "findAll");
        page.send({ 0: el(`<section>${form}</section>`) });
        const count = find.mock.calls.length;
        find.mockRestore();
        expectSame(page.all("input"), fields);
        return count;
      };
      expect(calls(1000)).toBeLessThan(20);
    });

    it("tables whose list becomes empty", () => {
      const read = (n: number): number => {
        const rows = { s: ["<tr><td>", "</td></tr>"], d: [{ _k: "r", 0: "x" }] };
        const page = new PatchPage({ s: ["", ""], 0: some(n, () => ({ 1: { s: ["<table><tbody>", "</tbody></table>"], 0: rows } })) });
        let characters = 0;
        const undo = (["slice", "indexOf", "lastIndexOf", "matchAll", "replace"] as const).map((name) => {
          const run = String.prototype[name] as (...args: any[]) => any;
          (String.prototype as any)[name] = function (this: string, ...args: any[]) {
            characters += this.length;
            return run.apply(this, args);
          };
          return () => void ((String.prototype as any)[name] = run);
        });
        try {
          page.send({ 0: changeAll(n, () => ({ 1: { 0: [["r", "r"]] } })) });
        } finally {
          undo.forEach((back) => back());
        }
        expectRight(page);
        return characters;
      };
      expect(grows(read)).toBeLessThan(2.5);
    });

    it("new rows with equal lists in them", () => {
      const calls = (n: number): number => {
        const inner = () => ({ s: ["<ul>", "</ul>"], 0: listOf([item("x"), item("y")]) });
        const page = new PatchPage({ s: ["", ""], 0: some(n, () => ({ 1: "1", 2: inner() })) });
        page.root.replaceChildren();
        const spies = [jest.spyOn(read, "contains"), jest.spyOn(read, "parentOf")];
        page.send({ 0: changeAll(n, () => ({ 1: "2" })) });
        const count = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
        spies.forEach((spy) => spy.mockRestore());
        expectRight(page);
        return count;
      };
      expect(grows(calls)).toBeLessThan(2.5);
    });
  });

  it("does not read a row that did not change", () => {
    const page = new PatchPage(many(1000));
    page.send({ 0: "2" });
    const rows = new Set<Node>(page.all("li"));
    const reads = new Map<string, number>();
    const restore: (() => void)[] = [];
    const count = (owner: any, name: string): void => {
      const own = Object.getOwnPropertyDescriptor(owner, name)!;
      const kind = own.get ? "get" : "value";
      const run = own[kind] as (...args: unknown[]) => unknown;
      const counted = function (this: Node, ...args: unknown[]): unknown {
        for (let n: Node | null = this; n; n = parentOf.call(n)) {
          if (rows.has(n)) reads.set(name, (reads.get(name) ?? 0) + 1);
        }
        return run.apply(this, args);
      };
      Object.defineProperty(owner, name, { ...own, [kind]: counted });
      restore.push(() => Object.defineProperty(owner, name, own));
    };
    const parentOf = Object.getOwnPropertyDescriptor(Node.prototype, "parentNode")!.get!;
    for (const name of ["nodeName", "nodeValue", "firstChild", "isEqualNode"]) count(Node.prototype, name);
    for (const name of ["getAttribute", "hasAttribute", "attributes", "firstElementChild", "matches", "querySelectorAll", "innerHTML"]) {
      count(Element.prototype, name);
    }
    try {
      jest.isolateModules(() => {
        // read-node keeps the getters, so it must see the ones that count.
        const { patch, PageMemory } = require("../state/patch");
        const { render } = require("../state/render");
        const { merge } = require("../state/merge");
        const { NodeKeys } = require("../utils/node-key");
        const memory = new PageMemory(new NodeKeys());
        const { parse } = require("./helpers/patch-page");
        const send = (message: any): void => {
          const { tree, lists } = merge(page.tree, message);
          const rendered = render(tree, page.tree, lists);
          page.tree = tree;
          patch(page.root, parse(rendered.html), page.hooks, memory, rendered);
        };
        send({ 0: "3" });
        send({ 1: [["u", "k5", { 2: "new" }]] });
        reads.clear();
        send({ 0: "4" });
        expect(Object.fromEntries(reads)).toEqual({});
        send({ 1: [["u", "k500", { 2: "new" }]] });
        const one = [...reads.values()].reduce((a, b) => a + b, 0);
        expect(one).toBeGreaterThan(0);
        expect(one).toBeLessThan(60);
      });
    } finally {
      restore.forEach((back) => back());
    }
    expectRight(page);
  });

  it("reads no property of a form directly", () => {
    class SafeKeys extends NodeKeys {
      of(e: Element): string | undefined {
        return read.getAttribute(e, "data-key") || undefined;
      }
      around(n: Node | null): string | undefined {
        for (; n; n = read.parentOf(n)) {
          const key = read.isElement(n) && !read.hasAttribute(n, "data-lvt-id") ? this.of(n) : undefined;
          if (key) return key;
        }
        return undefined;
      }
    }
    const trap = (root: ParentNode): void =>
      root.querySelectorAll("form").forEach((form) => {
        const names = new Set<string>();
        for (let o = Object.getPrototypeOf(form); o !== Object.prototype; o = Object.getPrototypeOf(o)) {
          Object.getOwnPropertyNames(o).forEach((name) => names.add(name));
        }
        names.delete("constructor");
        for (const name of names) {
          const real = Reflect.get(form, name);
          Object.defineProperty(form, name, {
            configurable: true,
            get: () => {
              const error = new Error(`form.${name}`);
              // The selectors of jsdom are a script too. Those of a browser are not.
              if (/nwsapi/.test(error.stack!)) return real;
              throw error;
            },
          });
        }
      });
    const { root, hooks } = new PatchPage({ s: ["<form>", "</form>", ""], 0: "", 1: many(20) });
    const memory = new PageMemory(new SafeKeys());
    let tree: any = around(many(20));
    trap(root);
    const send = (message: any, lists?: boolean): void => {
      const merged = merge(tree, message);
      const rendered = render(merged.tree, tree, lists ? merged.lists : undefined);
      tree = merged.tree;
      const to = parse(rendered.html);
      trap(to);
      hooks.guard = () => true;
      hooks.skip = (e) => read.hasAttribute(e, "lvt-ignore");
      patch(root, to, hooks, memory, rendered);
      expect(read.htmlOf(root)).toBe(parse(fullHTML(tree)).innerHTML);
    };
    function around(list: any) {
      return { s: ["<form>", "</form>", ""], 0: "", 1: list };
    }
    send({ 0: "x" });
    send({ 0: el("<b>1</b>") }, true);
    send({ 1: { 1: [["u", "k3", { 1: "new" }], ["r", "k4"], ["a", [item("z")]]] } }, true);
    send({ 1: { 1: [["o", [...Array.from({ length: 20 }, (_, i) => `k${19 - i}`).filter((k) => k !== "k4"), "z"]]] } }, true);
    send({ 1: many(20) });
    send({ 0: "", 1: "" });
  });
});

describe("what the client owns", () => {
  it("unlocks a keyed fieldset that moved into a new form", () => {
    const page = new PatchPage({
      s: ["", ""],
      0: el('<form class="a"><fieldset data-key="f"><input name="n"></fieldset></form>'),
    });
    const fieldset = page.find("fieldset");
    fieldset.querySelector("input")!.value = "typed";
    holdAttr(fieldset, "disabled", "");
    page.hooks.own = reapplyClientOwnedState;
    page.hooks.owned = () => [fieldset];
    page.send({ 0: el('<div><form class="b"><fieldset data-key="f"><input name="n"></fieldset></form></div>') });
    expect(page.find(".b fieldset")).toBe(fieldset);
    expect(fieldset.hasAttribute("disabled")).toBe(true);
    expect(fieldset.querySelector("input")!.value).toBe("typed");
    releaseAttr(fieldset, "disabled");
    expectRight(page);
  });

  it("keeps a class that a script gave to a row until the server changes the row", () => {
    const page = new PatchPage(pageOf(abc()));
    page.send({ 0: "2" });
    const b = page.find("[data-key=b]");
    b.classList.add("open");
    page.send({ 1: [["u", "a", { 1: "new" }], ["o", ["c", "b", "a"]]] });
    expect(b.className).toBe("open");
    page.send({ 1: [["u", "b", { 1: "new" }]] });
    expect(page.find("[data-key=b]")).toBe(b);
    expectRight(page);
  });
});

describe("one element", () => {
  const memory = () => new PageMemory(new NodeKeys());
  const row = (html: string) => parse(html, "ul").firstElementChild!;

  it("is updated and stays", () => {
    const page = new PatchPage(pageOf(abc()));
    const b = page.find("[data-key=b]");
    expect(patchElement(b, row('<li class="x" data-key="b"><b>new</b></li>'), page.hooks, memory())).toBe(b);
    expect(b.isEqualNode(row('<li class="x" data-key="b"><b>new</b></li>'))).toBe(true);
  });

  it("is replaced if the new one has another key", () => {
    const page = new PatchPage(pageOf(abc()));
    const to = row('<li data-key="z"></li>');
    expect(patchElement(page.find("[data-key=b]"), to, page.hooks, memory())).toBe(to);
    expect(keysOf(page)).toBe("azc");
  });
});

it("throws before the first question and the first change if a mark is lost", () => {
  const page = new PatchPage(pageOf(abc()));
  page.send({ 1: [["a", [item("d")]]] });
  const { tree, lists } = merge(page.tree, { 0: "2" } as any);
  const rendered = render(tree, page.tree, lists);
  const before = page.root.innerHTML;
  page.hooks.guard = jest.fn(() => true);
  const to = parse(rendered.html);
  expect(rendered.marks).toBe(1);
  expect(() => patch(page.root, to, page.hooks, page.memory, { ...rendered, marks: 2 })).toThrow(NeedsAllRows);
  expect(page.memory.behind).toBe(false);
  expect(page.memory.rowsOf((page.tree as any)[1], page.find("ul"))).toHaveLength(4);
  expect(page.hooks.guard).not.toHaveBeenCalled();
  expect(page.root.innerHTML).toBe(before);
});
