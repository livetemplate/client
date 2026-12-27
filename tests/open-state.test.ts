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
    return Array.from(wrapper.querySelectorAll("details"), (el) => el.open);
  };
  const reply = (result: string, automatic = false) => ({ from: { n: 1, automatic }, ended: [{ n: 1, result }] });

  it("stays open if the action changed nothing on the page", () => {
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
    expect(find<HTMLDetailsElement>("details").open).toBe(false);
  });
  it("stays open after an error", () => expect(choose("button", reply("refused"))).toEqual([true, true]));
  it("stays open after an automatic save", () => expect(choose("button", reply("accepted", true))).toEqual([true, true]));
  it("stays open after a push", () => expect(choose("button", { from: "push" })).toEqual([true, true]));
  it("stays open if the action started in its <summary>", () => expect(choose("b", reply("accepted"))).toEqual([true, true]));
  it("stays open if the template says open", () => expect(choose("button", reply("accepted"), " open")).toEqual([true, false]));
  it("stays open with lvt-ignore-attrs", () => expect(choose("button", reply("accepted"), " lvt-ignore-attrs")).toEqual([true, false]));
});
