import { FocusKeeper } from "../dom/focus";
import { LiveTemplateClient } from "../livetemplate-client";

let client: any;
let wrapper: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<button id="outside"></button><div data-lvt-id="w"></div>`;
  wrapper = document.body.lastElementChild as HTMLElement;
  client = new LiveTemplateClient();
});
afterEach(() => client.disconnect());

const show = (html: string) => client.updateDOM(wrapper, { s: [html] });
const find = <T extends HTMLElement = HTMLInputElement>(selector: string) => wrapper.querySelector(selector) as T;

describe("the focus after an update", () => {
  const rows = (...keys: string[]) => ({
    s: ["<ul>", "</ul>"],
    0: { s: [`<li data-key="`, `"><input value="some text"></li>`], d: keys.map((k) => ({ 0: k })), m: { idKey: "0" } },
  });
  /** A new key gives a new element. */
  const form = (key: string, name: string, value = "") => show(`<p data-key="${key}"><input name="${name}" value="${value}"></p>`);

  it.each(["a", "b", "c"])("stays in the field of row %s, with its selection and its direction", (key) => {
    client.updateDOM(wrapper, rows("a", "b", "c"));
    const field = find(`[data-key="${key}"] input`);
    field.focus();
    field.setSelectionRange(2, 6, "backward");
    client.updateDOM(wrapper, { 0: [["o", ["c", "b", "a"]]] });
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([2, 6, "backward"]);
  });

  it("goes to the field that takes the place of the old one, and the caret stays with its word", () => {
    form("1", "q", "one two");
    const old = find("input");
    old.focus();
    old.setSelectionRange(4, 4);
    form("2", "q", "zero one two");
    const field = find("input");
    expect(field).not.toBe(old);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(9);
  });

  it("does not go to a different field when the field is gone", () => {
    form("1", "q");
    find("input").focus();
    form("2", "r");
    expect(document.activeElement).toBe(document.body);
  });

  it("goes back to the field from which the user went to an element that the update removes", () => {
    const list = `<div tabindex="-1">apple</div>`;
    show(`<input name="q" value="ap">${list}`);
    const field = find("input");
    const pick = () => {
      field.focus();
      field.setSelectionRange(1, 1);
      find("div").focus();
    };
    pick();
    show(`<input name="q" value="ap">`);
    expect([document.activeElement, field.selectionStart]).toEqual([field, 1]);
    show(`<input name="q" value="ap">${list}<p></p>`);
    pick();
    show(`<input name="q" value="ap">${list}`);
    expect(document.activeElement).toBe(find("div"));
  });

  it("is not taken from a button that a script focused during the update", () => {
    form("1", "q");
    const button = document.getElementById("outside")!;
    find("input").focus();
    const { giveBack } = client.focus;
    client.focus.giveBack = function (...args: unknown[]) {
      button.focus();
      giveBack.apply(this, args);
    };
    form("2", "q");
    expect(document.activeElement).toBe(button);
  });

  it("is not taken from an element outside the page of the server", () => {
    show(`<input name="q" autofocus>`);
    const button = document.getElementById("outside")!;
    find("input").focus();
    button.focus();
    show(`<input name="q" class="new" autofocus>`);
    expect(document.activeElement).toBe(button);
  });

  /** As in a browser that takes the focus and the scroll position from an element that moves. */
  const move = (el: HTMLElement) => {
    const keeper = new FocusKeeper();
    keeper.remember(wrapper);
    el.remove();
    el.scrollTop = 0;
    document.getSelection()!.removeAllRanges();
    wrapper.append(el);
    keeper.giveBack(wrapper);
  };

  it("keeps the scroll position of a long text", () => {
    show(`<textarea>long</textarea><p></p>`);
    const area = find<HTMLTextAreaElement>("textarea");
    area.focus();
    area.scrollTop = 40;
    move(area);
    expect(document.activeElement).toBe(area);
    expect(area.scrollTop).toBe(40);
  });

  it("keeps the selection in an element with contenteditable", () => {
    show(`<div contenteditable tabindex="0">some text</div>`);
    const editor = find("div");
    Object.defineProperty(editor, "isContentEditable", { value: true }); // jsdom does not have it
    editor.focus();
    const text = editor.firstChild!;
    document.getSelection()!.setBaseAndExtent(text, 6, text, 2);
    move(editor);
    const { anchorNode, anchorOffset, focusOffset } = document.getSelection()!;
    expect(document.activeElement).toBe(editor);
    expect([anchorNode, anchorOffset, focusOffset]).toEqual([text, 6, 2]);
  });
});
