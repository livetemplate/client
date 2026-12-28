import { LiveTemplateClient } from "../livetemplate-client";
import { openPopovers } from "./helpers/open-popovers";

let client: any;
let wrapper: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<div data-lvt-id="w"></div>`;
  wrapper = document.body.firstElementChild as HTMLElement;
  client = new LiveTemplateClient();
});
afterEach(() => {
  client.disconnect();
  jest.restoreAllMocks();
});

const find = <T extends HTMLElement>(selector: string) => wrapper.querySelector(selector) as T;
/** `open` is the attribute as the server sends it, or "". */
const show = (tag: string, open: string, text: string) =>
  client.updateDOM(wrapper, { s: [`<${tag} id="x"`, `><p>`, `</p></${tag}>`], 0: open, 1: text });
const isOpen = (tag: string) => find(tag).hasAttribute("open");

describe.each(["details", "dialog"])("the open state of a <%s>", (tag) => {
  const toggle = () => find(tag).toggleAttribute("open");

  it("that the user opened stays, and its content changes", () => {
    show(tag, "", "a");
    toggle();
    show(tag, "", "b");
    show(tag, "", "c");
    expect([isOpen(tag), find("p").textContent]).toEqual([true, "c"]);
  });

  it("that the user closed stays closed while the server says open", () => {
    show(tag, " open", "a");
    toggle();
    show(tag, " open", "b");
    expect([isOpen(tag), find("p").textContent]).toEqual([false, "b"]);
  });

  it("follows the server when the server changes it", () => {
    show(tag, "", "a");
    show(tag, " open", "b");
    expect(isOpen(tag)).toBe(true);
    toggle();
    show(tag, "", "c");
    expect(isOpen(tag)).toBe(false);
    show(tag, " open", "d");
    expect(isOpen(tag)).toBe(true);
    show(tag, "", "e");
    expect(isOpen(tag)).toBe(false);
  });

  it("goes back with ctx.ResetField, in both directions", () => {
    const reset = () => client.user.decide({ from: "push", reset: ["x"] });
    show(tag, "", "a");
    toggle();
    reset();
    expect(isOpen(tag)).toBe(false);
    show(tag, " open", "b");
    toggle();
    reset();
    expect(isOpen(tag)).toBe(true);
    show(tag, " open", "c");
    toggle();
    show(tag, " open", "d");
    expect(isOpen(tag)).toBe(false); // a change after the command is a change of the user again
  });

  it("stays if the user was faster than the script of the page", () => {
    wrapper.innerHTML = `<${tag} id="x" open><p>a</p></${tag}>`;
    client.user.attach(wrapper);
    client.sentNow = { cause: { from: "connect" } };
    show(tag, "", "b");
    expect(isOpen(tag)).toBe(true);
    show(tag, "", "c");
    expect(isOpen(tag)).toBe(true);
  });
});

it("closes a modal dialog with close(), so that it does not block the page", () => {
  const close = jest.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  const { prototype } = HTMLDialogElement;
  const own = Object.getOwnPropertyDescriptor(prototype, "close");
  Object.defineProperty(prototype, "close", { configurable: true, value: close });
  try {
    show("dialog", " open", "a");
    show("dialog", "", "b");
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    if (own) Object.defineProperty(prototype, "close", own);
    else delete (prototype as any).close;
  }
});

describe("an open popover", () => {
  const hide = jest.fn();

  beforeEach(() => {
    hide.mockClear();
    (HTMLElement.prototype as any).hidePopover = hide;
  });
  afterEach(() => delete (HTMLElement.prototype as any).hidePopover);

  it("shows its new content at once, and only ctx.ResetField closes it", () => {
    client.updateDOM(wrapper, { s: [`<div popover id="x">`, `</div>`], 0: "a" });
    openPopovers.add(find("div"));
    client.updateDOM(wrapper, { 0: "b" });
    expect(find("div").textContent).toBe("b");
    expect(hide).not.toHaveBeenCalled();
    client.user.decide({ from: "push", reset: ["x"] });
    expect(hide).toHaveBeenCalledTimes(1);
  });
});

it("ctx.ResetField empties a file input, and warns about a name that is not there", () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  client.updateDOM(wrapper, { s: [`<input type="file" name="photo"><p id="text"></p>`] });
  const input = find<HTMLInputElement>("input");
  let value = "C:\\fakepath\\a.png";
  Object.defineProperty(input, "value", { get: () => value, set: (v) => (value = v) });
  const emptied = jest.spyOn(client.uploadHandler, "inputEmptied");
  client.user.decide({ from: "push", reset: ["photo", "", "text", "nothing"] });
  expect(value).toBe("");
  expect(emptied).toHaveBeenCalledWith(input);
  expect(warn.mock.calls.map((call) => call.join(" ").match(/id "(.*)"/)?.[1])).toEqual(["text", "nothing"]);
});

it("ctx.ResetField leaves a file that the user chose after the action", () => {
  client.updateDOM(wrapper, { s: [`<input type="file" name="photo">`] });
  const input = find<HTMLInputElement>("input");
  let value = "";
  Object.defineProperty(input, "value", { get: () => value, set: (v) => (value = v) });
  client.actions.next();
  value = "C:\\fakepath\\a.png";
  input.dispatchEvent(new Event("change", { bubbles: true }));
  client.user.decide({ from: { n: 1, automatic: false }, reset: ["photo"] });
  expect(value).not.toBe("");
  client.actions.next();
  client.user.decide({ from: { n: 2, automatic: false }, reset: ["photo"] });
  expect(value).toBe("");
});

describe("a <details> menu, after an action that started inside it", () => {
  const page = (text: string, more = "") =>
    client.updateDOM(wrapper, { s: [`<details${more}><summary><b>Menu</b></summary><details><button>a</button></details></details><p>`, "</p>"], 0: text });
  /** The user opens both, clicks on an element, and the update comes. */
  const choose = (selector: string, cause: object, more?: string): boolean[] => {
    page("a", more);
    wrapper.querySelectorAll("details").forEach((el) => el.setAttribute("open", ""));
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find(selector), event: "click" });
    client.user.start(wrapper, cause);
    find("p").textContent = "b";
    client.user.end(cause, true);
    for (const end of (cause as any).ended ?? []) client.user.saveEnds({ ...end, automatic: (cause as any).from.automatic });
    return Array.from(wrapper.querySelectorAll("details"), (el) => el.open);
  };
  const reply = (result: string, automatic = false) => ({ from: { n: 1, automatic }, ended: [{ n: 1, result }] });

  it("stays open as long as nothing changes on the page", () => {
    page("a");
    find("details").setAttribute("open", "");
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find("button"), event: "click" });
    client.sentNow = { cause: reply("accepted") };
    client.updateDOM(wrapper, {});
    client.sentNow = undefined;
    expect(find<HTMLDetailsElement>("details").open).toBe(true);
  });

  it("closes", () => expect(choose("button", reply("accepted"))).toEqual([false, false]));
  it("closes also around a form with a field that hides parentElement", () => {
    client.updateDOM(wrapper, { s: ["<details><form><button>a</button></form></details><p>", "</p>"], 0: "a" });
    find("details").setAttribute("open", "");
    Object.defineProperty(find("form"), "parentElement", { value: null }); // jsdom does not hide it for a name
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find("button"), event: "click" });
    client.user.start(wrapper, reply("accepted"));
    find("p").textContent = "b";
    client.user.end(reply("accepted"), true);
    client.user.saveEnds({ n: 1, result: "accepted" });
    expect(find<HTMLDetailsElement>("details").open).toBe(false);
  });

  /** An app such as lvtpb stores the choice, answers with the same page, and pushes the change. */
  describe("if the change comes after the answer", () => {
    const FORM = `<form><input name="title"><button>Add</button></form>`;
    const answer = (result = "accepted", inside = "<button>a</button>") => {
      client.updateDOM(wrapper, { s: [`<details><summary>Menu</summary>${inside}</details><i tabindex="0"></i><p>`, "</p>"], 0: "a" });
      find("details").setAttribute("open", "");
      find("input,button").focus();
      find("button").focus();
      const form = find("form");
      client.user.saveStarts({ n: 1, automatic: false }, {}, { element: form ?? find("button"), event: form ? "submit" : "click" });
      client.updateDOM(wrapper, {});
      client.user.saveEnds({ n: 1, result });
      return find<HTMLDetailsElement>("details");
    };
    const push = (text = "b") => client.updateDOM(wrapper, { 0: text });
    const key = (name: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

    it("closes with it, one time", () => {
      const menu = answer();
      expect(menu.open).toBe(true);
      push();
      expect(menu.open).toBe(false);
      menu.setAttribute("open", "");
      push("c");
      expect(menu.open).toBe(true);
    });

    it("closes also if the change takes the clicked button away", () => {
      const menu = answer("accepted", "<button>a</button>");
      find("button").remove();
      push();
      expect(menu.open).toBe(false);
    });

    it.each<[string, () => void]>([
      ["pressed something", () => find("i").dispatchEvent(new Event("pointerdown", { bubbles: true }))],
      ["moved the focus with Tab", () => key("Tab")],
      ["pressed a key", () => key("ArrowDown")],
    ])("stays open if the user %s since then", (_, act) => {
      const menu = answer();
      act();
      push();
      expect(menu.open).toBe(true);
    });

    it("closes also if a script gives the focus back to the <summary>", () => {
      const menu = answer();
      find("summary").tabIndex = 0;
      find("summary").focus();
      push();
      expect(menu.open).toBe(false);
    });

    it("stays open if the user goes on in a field in it", () => {
      const menu = answer("accepted", FORM);
      push();
      expect([menu.open, document.activeElement]).toEqual([true, find("input")]);
    });
  });

  it("stays open around a field that has the focus, and around one that gets it when its form opens", () => {
    const send = (isLocked: boolean) => {
      client.updateDOM(wrapper, { s: [`<details><form><input name="title"><button>Add</button></form></details><p>`, "</p>"], 0: "a" });
      find("details").setAttribute("open", "");
      find("input").focus();
      if (isLocked) find("button").focus();
      client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find("form"), event: "submit" });
      find<HTMLInputElement>("input").disabled = isLocked;
      client.updateDOM(wrapper, { 0: "b" });
      find<HTMLInputElement>("input").disabled = isLocked;
      client.user.saveEnds({ n: 1, result: "accepted" });
      return find<HTMLDetailsElement>("details").open;
    };
    expect(send(false)).toBe(true);
    expect(send(true)).toBe(true);
  });
  it("stays open after an error", () => expect(choose("button", reply("refused"))).toEqual([true, true]));
  it("closes with the push of a different person that comes before the answer, as before", () => expect(choose("button", { from: "push" })).toEqual([false, false]));

  it.each<[string, string, string | undefined, boolean]>([
    ["a form around it", "<form><details><summary>Menu</summary><button>a</button></details></form>", "form", false],
    ["a radio button in it that sends the form", `<details><summary>Menu</summary><form><input type="radio" name="r"></form></details>`, "form", false],
    ["a link in it with a script that sends a form beside it", `<details><summary>Menu</summary><a href="#x">a</a></details><form></form>`, "form", false],
    ["a script that sends a message", "<details><summary>Menu</summary><button>a</button></details>", undefined, false],
    ["an automatic save", "<details><summary>Menu</summary><button>a</button></details>", "button", true],
  ])("with %s", (_, html, element, automatic) => {
    client.updateDOM(wrapper, { s: [`${html}<p>`, "</p>"], 0: "a" });
    find("details").setAttribute("open", "");
    find("summary").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    find("details button,details input,details a").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    client.user.saveStarts({ n: 1, automatic }, {}, element ? { element: find(element), event: element === "form" ? "submit" : "click" } : {});
    client.updateDOM(wrapper, { 0: "b" });
    expect(find<HTMLDetailsElement>("details").open).toBe(automatic);
  });

  it.each(["[name=all]", "label"])("stays open while the user presses %s in it, and the change of a text field sends the form", (css) => {
    client.updateDOM(wrapper, { s: [`<form name="save"><input name="q"><details><summary>Menu</summary><label>All <input type="checkbox" name="all"></label></details></form><p>`, "</p>"], 0: "a" });
    find("details").setAttribute("open", "");
    find("input").focus();
    find(css).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    find("input").blur();
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find("form"), event: "submit" });
    client.updateDOM(wrapper, { 0: "b" });
    expect(find<HTMLDetailsElement>("details").open).toBe(true);
  });

  it("closes if a button in it makes a script click a different one, outside of the menu", () => {
    client.updateDOM(wrapper, { s: [`<details><summary>Menu</summary><b tabindex="0">a</b></details><button>Send</button><p>`, "</p>"], 0: "a" });
    find("details").setAttribute("open", "");
    find("b").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    find("button").click();
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: find("button"), event: "click" });
    client.updateDOM(wrapper, { 0: "b" });
    expect(find<HTMLDetailsElement>("details").open).toBe(false);
  });

  it("closes if a script clicks a button in it that sends the form around it", () => {
    client.updateDOM(wrapper, { s: [`<form name="pick"><details><summary>Menu</summary><button>a</button></details></form><p>`, "</p>"], 0: "a" });
    find("details").setAttribute("open", "");
    find("summary").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const { form } = find<HTMLButtonElement>("button");
    client.user.saveStarts({ n: 1, automatic: false }, {}, { element: form, event: "submit", by: find("button") });
    client.updateDOM(wrapper, { 0: "b" });
    expect(find<HTMLDetailsElement>("details").open).toBe(false);
  });

  it("stays open after a push, if the user only opened it and a script sends something", () => {
    page("a");
    find("summary").tabIndex = 0;
    find("summary").focus();
    find("details").setAttribute("open", "");
    client.user.saveStarts({ n: 1, automatic: false }, {});
    page("b");
    expect(find<HTMLDetailsElement>("details").open).toBe(true);
  });
  it("stays open if the action started in its <summary>", () => expect(choose("b", reply("accepted"))).toEqual([true, true]));
  it("stays open if the template says open", () => expect(choose("button", reply("accepted"), " open")).toEqual([true, false]));
  it("stays open with lvt-ignore-attrs", () => expect(choose("button", reply("accepted"), " lvt-ignore-attrs")).toEqual([true, false]));
});
