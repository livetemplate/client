import { LostNote, type LostState } from "../dom/lost-note";

const TEXT: Record<LostState, string> = {
  unsent: "Not sent, because there is no connection. Try again.",
  unknown: "No answer came. Look at the page before you try again.",
  old: "New data did not arrive. This page can show old data.",
  waits: "A new page is ready. Send or copy your text, and then open it.",
  moved: "This page is not available any more. Copy your text, and then open the new page.",
};
const ALL = Object.keys(TEXT) as LostState[];

let lost: LostNote;
let events: { state: LostState; action?: string; href?: string }[];
const hear = (e: Event) => events.push((e as CustomEvent).detail);
const notes = () => Array.from(document.querySelectorAll<HTMLElement>("[data-lvt-note]"));
const note = () => notes()[0];
const inside = (selector: string) => note().shadowRoot!.querySelector<HTMLElement>(selector);
const page = (html: string) => (document.body.innerHTML = html);
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  page("");
  events = [];
  document.addEventListener("lvt:lost", hear);
  lost = new LostNote();
});
afterEach(() => {
  lost.hide(...ALL);
  document.removeEventListener("lvt:lost", hear);
});

describe("the note without work in the app", () => {
  it.each(ALL)("%s shows its text", (state) => {
    lost.show(state, { href: state === "waits" || state === "moved" ? "/new" : undefined });
    expect(note().textContent).toBe(TEXT[state]);
    expect([note().lang, note().dir]).toEqual(["en", "ltr"]);
    expect(note().getAttribute("role")).toBe(state === "old" || state === "waits" ? "status" : "alert");
    expect(note().getAttribute("popover")).toBe("manual");
    const isClick = state === "unsent" || state === "unknown";
    expect(inside("button")?.getAttribute("aria-label")).toBe(isClick ? "Close" : undefined);
    expect(inside("a")?.getAttribute("href")).toBe(isClick || state === "old" ? undefined : "/new");
    lost.hide(state);
    expect(notes()).toEqual([]);
  });

  it("shows one note, the most important one, and then the next", () => {
    const order: LostState[] = ["old", "unsent", "unknown", "waits", "moved"];
    for (const state of order) {
      lost.show(state);
      expect(notes().map((n) => n.dataset.lvtNote)).toEqual([state]);
    }
    for (const state of order.slice().reverse()) {
      expect(note().dataset.lvtNote).toBe(state);
      lost.hide(state);
    }
    expect(notes()).toEqual([]);
  });

  it("does not say Try again while an action has no answer", () => {
    lost.show("unknown");
    lost.show("unsent");
    expect(note().textContent).toBe(TEXT.unknown);
  });

  it("closes both clicks with the x, and shows the next state", () => {
    lost.show("old");
    lost.show("unsent");
    lost.show("unknown");
    inside("button")!.click();
    expect(note().dataset.lvtNote).toBe("old");
  });

  it("is a new element for a second lost click, so a screen reader speaks again", () => {
    lost.show("unsent");
    const first = note();
    lost.show("unsent");
    expect(notes()).toHaveLength(1);
    expect(note()).not.toBe(first);
  });

  it("stays the same element for a state that is already on", () => {
    lost.show("old");
    const first = note();
    lost.show("old");
    lost.hide("unsent");
    expect(note()).toBe(first);
    expect(events).toEqual([{ state: "old" }]);
  });

  it("takes the last address", () => {
    lost.show("waits", { href: "/a" });
    lost.show("waits", { href: "/b" });
    expect(inside("a")!.getAttribute("href")).toBe("/b");
  });

  it("never takes the focus, and gives it back", () => {
    page(`<input>`);
    const input = document.querySelector("input")!;
    input.focus();
    lost.show("unsent");
    expect(document.activeElement).toBe(input);
    inside("button")!.focus();
    note().dispatchEvent(new FocusEvent("focusin", { relatedTarget: input }));
    expect(document.activeElement).toBe(note());
    inside("button")!.click();
    expect(document.activeElement).toBe(input);
  });
});

describe("the text of the app", () => {
  it.each(ALL)("%s has the content of its element", (state) => {
    page(`<div data-lvt-lost="${state}" hidden>Ein <b>Text</b></div>`);
    lost.show(state);
    expect(note().innerHTML).toBe("Ein <b>Text</b>");
    expect(note().hidden).toBe(false);
  });

  it("has one text for both clicks, but the element of the state wins", () => {
    page(`<div data-lvt-lost hidden>both</div><div data-lvt-lost="unknown" hidden>one</div>`);
    lost.show("unsent");
    expect(note().textContent).toBe("both");
    lost.show("unknown");
    expect(note().textContent).toBe("one");
    lost.hide("unknown", "unsent");
    lost.show("old");
    expect(note().textContent).toBe(TEXT.old);
  });

  it("copies no script, id, name, focus or action", () => {
    page(`<form data-lvt-lost="unsent" hidden><input name="attributes" autofocus><script>1</script>
      <b id="a" lvt-on:click="x" data-lvt-target="y" title="t">Text</b></form>`);
    lost.show("unsent");
    expect(note().innerHTML.trim()).toBe(`<input>\n      <b title="t">Text</b>`);
    expect(document.querySelectorAll("#a, script")).toHaveLength(2);
  });

  it("reads a template", () => {
    page(`<template data-lvt-lost="old">Alt</template>`);
    lost.show("old");
    expect(note().textContent).toBe("Alt");
  });

  it("uses the link and the button of the app", () => {
    page(`<div data-lvt-lost="moved" hidden><a href="/help">Hilfe</a> <a>Neue Seite</a></div>
      <div data-lvt-lost="unsent" hidden>Nicht gesendet <button><i>Zu</i></button></div>`);
    lost.show("moved", { href: "/new" });
    expect(Array.from(note().querySelectorAll("a"), (a) => a.getAttribute("href"))).toEqual(["/help", "/new"]);
    expect(inside("a")).toBeNull();
    lost.hide("moved");
    lost.show("unsent");
    expect(inside("button")).toBeNull();
    note().querySelector("i")!.click();
    expect(notes()).toEqual([]);
  });

  it("keeps the way to the new page if the text has no link for it", () => {
    page(`<div data-lvt-lost="waits" hidden>Neu. <a href="/help">Hilfe</a></div>`);
    lost.show("waits", { href: "/new" });
    expect(inside("a")!.getAttribute("href")).toBe("/new");
  });

  it("takes the class, the style and the language", () => {
    page(`<div data-lvt-lost="unsent" class="toast big" style="top: 0px" lang="ar" dir="rtl" id="x" hidden>x</div>`);
    lost.show("unsent");
    expect(note().className).toBe("toast big");
    expect(note().style.top).toBe("0px");
    expect([note().lang, note().dir, note().id]).toEqual(["ar", "rtl", ""]);
  });
});

describe("a note that is off", () => {
  it.each(ALL)("%s shows nothing for an empty element, and the event comes", (state) => {
    page(`<div data-lvt-lost="${state}" hidden>\n <!-- off --> </div>`);
    lost.show(state, { action: "save", href: "/new" });
    expect(notes()).toEqual([]);
    expect(events).toEqual([{ state, action: "save", href: "/new" }]);
  });

  it("turns off both clicks, and no other state", () => {
    page(`<div data-lvt-lost hidden></div>`);
    lost.show("unsent");
    lost.show("unknown");
    expect(notes()).toEqual([]);
    lost.show("old");
    expect(note().textContent).toBe(TEXT.old);
    expect(events.map((e) => e.state)).toEqual(["unsent", "unknown", "old"]);
  });

  it("does not hide the next state", () => {
    page(`<div data-lvt-lost="unknown" hidden></div>`);
    lost.show("unsent");
    lost.show("unknown");
    expect(note().dataset.lvtNote).toBe("unsent");
  });

  it("is on for an element with only an image", () => {
    page(`<div data-lvt-lost="old" hidden><img alt="alt"></div>`);
    lost.show("old");
    expect(note().querySelector("img")).not.toBeNull();
  });
});

describe("lvt:lost", () => {
  it("comes from the element of the action, or from the document if it is gone", () => {
    page(`<form><input name="dispatchEvent"></form>`);
    const form = document.querySelector("form")!;
    const targets: unknown[] = [];
    const listener = (e: Event) => targets.push(e.target);
    document.addEventListener("lvt:lost", listener);
    lost.show("unsent", { from: form, action: "save" });
    form.remove();
    lost.show("unsent", { from: form, action: "save" });
    document.removeEventListener("lvt:lost", listener);
    expect(targets).toEqual([form, document]);
    expect(events).toHaveLength(2);
  });
});

// jsdom has no layout. As in a browser, a click finds only what is in the last open dialog.
describe("an open dialog", () => {
  const dialog = () => document.querySelector("dialog")!;
  beforeEach(() => {
    (document as any).elementFromPoint = () => {
      const open = document.querySelector("dialog[open]");
      return note().closest("dialog") === open ? note() : open;
    };
  });
  afterEach(() => delete (document as any).elementFromPoint);

  it("holds the note, and gives it back to the body", async () => {
    page(`<dialog open></dialog>`);
    lost.show("unsent");
    expect(note().parentNode).toBe(dialog());
    dialog().removeAttribute("open");
    await settled();
    expect(note().parentNode).toBe(document.body);
    dialog().setAttribute("open", "");
    await settled();
    expect(note().parentNode).toBe(dialog());
    dialog().remove();
    await settled();
    expect(note().parentNode).toBe(document.body);
  });

  it("gets no click from the note", () => {
    page(`<dialog open></dialog>`);
    let clicks = 0;
    dialog().addEventListener("click", () => clicks++);
    lost.show("unsent");
    note().click();
    inside("button")!.click();
    expect(clicks).toBe(0);
    expect(notes()).toEqual([]);
  });

  it("does not bring back a note that a script of the page removed", async () => {
    lost.show("unsent");
    note().remove();
    await settled();
    expect(notes()).toEqual([]);
  });
});
