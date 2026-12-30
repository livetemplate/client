/**
 * What Change() saves, and when. These are the duties of the auto-wirer of before, on
 * events/change.ts and utils/tick-fields.ts (M5e decisions 14 and 22).
 */
import { attachEvents, type Act } from "../events/attach";
import { TickFields } from "../utils/tick-fields";
import { fire, type } from "./helpers/user";

let root: HTMLElement;
let sent: Act[];
let end: AbortController;
let canSave: boolean;

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => root.querySelector<T>(selector)!;
const wait = (ms: number) => jest.advanceTimersByTime(ms);
const data = () => sent.map((act) => act.data);

function page(html: string): void {
  root.innerHTML = html;
  attachEvents(root, { send: (act) => void sent.push(act), signal: end.signal, hasChange: () => canSave });
}

function choose(selector: string, value?: string): void {
  const field = $<HTMLInputElement>(selector);
  if (value !== undefined) field.value = value;
  else if (field.type === "checkbox" || field.type === "radio") field.checked = true;
  fire(field, new Event("input", { bubbles: true }));
  fire(field, new Event("change", { bubbles: true }));
}

beforeEach(() => {
  jest.useFakeTimers();
  document.body.innerHTML = `<div data-lvt-id="page"></div>`;
  root = document.body.firstElementChild as HTMLElement;
  [sent, end, canSave] = [[], new AbortController(), true];
});

afterEach(() => {
  end.abort();
  jest.useRealTimers();
});

describe("the capability of Change()", () => {
  it("sends nothing without it, and sends as soon as the server has it", () => {
    canSave = false;
    page(`<input name="Title">`);
    type($("input"), "a");
    wait(300);
    expect(sent).toEqual([]);
    canSave = true;
    type($("input"), "ab");
    wait(300);
    expect(data()).toEqual([{ Title: "ab" }]);
  });

  it("sends nothing after the signal ends", () => {
    page(`<input name="Title">`);
    end.abort();
    type($("input"), "a");
    wait(300);
    expect(sent).toEqual([]);
  });
});

describe("the pause", () => {
  it("is 300 ms, one time for letters that follow each other", () => {
    page(`<input name="Title">`);
    type($("input"), "a");
    wait(299);
    type($("input"), "ab");
    wait(299);
    expect(sent).toEqual([]);
    wait(1);
    expect(sent.map((a) => [a.action, a.data, a.automatic])).toEqual([["change", { Title: "ab" }, true]]);
  });

  it.each([
    ["lvt-mod:debounce", 500],
    ["lvt-debounce", 300], // M5e decision 22: it has no effect any more
  ])("%s=500: %d ms", (attribute, ms) => {
    page(`<input name="Title" ${attribute}="500">`);
    type($("input"), "a");
    wait(ms - 1);
    expect(sent).toEqual([]);
    wait(1);
    expect(sent).toHaveLength(1);
  });
});

describe("each named field saves, also without a binding in the template", () => {
  it.each<[string, string, string | undefined, object]>([
    ["a textarea", `<textarea name="Bio"></textarea>`, "text", { Bio: "text" }],
    ["a select", `<select name="s"><option>a</option><option>b</option></select>`, "b", { s: "b" }],
    ["a checkbox sends a boolean", `<input type="checkbox" name="on">`, undefined, { on: true }],
    ["a radio button sends its value", `<input type="radio" name="c" value="red">`, undefined, { c: "red" }],
  ])("%s", (_, html, value, expected) => {
    page(html);
    choose("[name]", value);
    wait(300);
    expect(data()).toEqual([expected]);
  });

  it("a field that an update adds, or puts in the place of one", () => {
    page(`<p><input name="a"></p>`);
    $("p").innerHTML = `<input name="b"><select name="s"><option>x</option></select>`;
    choose("[name=b]", "1");
    choose("[name=s]", "x");
    wait(300);
    expect(data()).toEqual([{ s: "x" }, { b: "1" }]); // a select has no pause
  });
});

describe("what never saves", () => {
  it.each([
    ["a hidden input", `<input type="hidden" name="x">`],
    ["a submit input", `<input type="submit" name="x">`],
    ["a button input", `<input type="button" name="x">`],
    ["a button", `<button name="x">y</button>`],
    ["a field with lvt-on:input", `<input name="x" lvt-on:input="typed">`],
    ["a select with lvt-on:change", `<select name="x" lvt-on:change="chose"><option>a</option></select>`],
    ["a field of a form with lvt-form:no-intercept", `<form lvt-form:no-intercept><input name="x"></form>`],
    ["a select of a form with lvt-form:no-intercept", `<form lvt-form:no-intercept><select name="x"><option>a</option></select></form>`],
    ["a marked input", `<input name="ssn" data-lvt-redact="ssn">`],
    ["a marked select", `<select name="ssn" data-lvt-redact="ssn"><option>a</option></select>`],
  ])("%s", (_, html) => {
    page(html);
    choose("[name]", $<HTMLInputElement>("[name]").tagName === "SELECT" ? "a" : "secret");
    wait(300);
    expect(sent.filter((a) => a.action === "change")).toEqual([]);
  });

  it.each([
    ["a marked field in another form has its name", `<form><input name="ssn" data-lvt-redact="ssn"></form>`, `<input id="own" name="ssn">`],
    ["its name is the redact name of a marked field", `<input name="other" data-lvt-redact="ssn">`, `<input id="own" name="ssn">`],
    ["it is a select", `<input name="ssn" data-lvt-redact="ssn">`, `<select id="own" name="ssn"><option>a</option></select>`],
  ])("an unmarked field, if %s", (_, marked, own) => {
    page(marked + own);
    choose("#own", "a");
    wait(300);
    expect(sent).toEqual([]);
  });

  it("an unmarked field, if the marked field is outside the root or comes later", () => {
    document.body.insertAdjacentHTML("beforeend", `<input name="a" data-lvt-redact="a">`);
    page(`<input id="one" name="a"><input id="two" name="b">`);
    choose("#one", "1");
    root.insertAdjacentHTML("beforeend", `<input name="b" data-lvt-redact="b">`);
    choose("#two", "2");
    wait(300);
    expect(sent).toEqual([]);
  });
});

describe("TickFields: the ticks that the template writes", () => {
  const box = (type: string, name: string) => [`<input type="${type}" name="${name}" `, `>`];
  const names = (tree: unknown) => {
    const ticks = new TickFields();
    ticks.note(tree);
    return ["on", "c", "Title"].filter((name) => ticks.has(name));
  };

  it.each([
    ["a checkbox", { s: box("checkbox", "on"), 0: "" }, ["on"]],
    ["a radio button", { s: box("radio", "c"), 0: "checked" }, ["c"]],
    ["a nested tree", { s: ["<div>", "</div>"], 0: { s: box("checkbox", "on"), 0: "" } }, ["on"]],
    ["the rows of a list", { s: ["<ul>", "</ul>"], 0: { s: box("checkbox", "on"), d: [{ 0: "" }] } }, ["on"]],
    ["the full row of a list", { 0: { d: [{ 0: { s: box("radio", "c"), 0: "" } }] } }, ["c"]],
    ["not a tick that does not change", { s: [`<input type="checkbox" name="on" checked>`] }, []],
    ["not a text field", { s: [`<input name="Title" value="`, `">`], 0: "a" }, []],
    ["not a slot after the tag", { s: [`<input type="checkbox" name="on"><p `, `>`], 0: "" }, []],
  ])("%s", (_, tree, expected) => {
    expect(names(tree)).toEqual(expected);
  });

  it("clear() forgets them", () => {
    const ticks = new TickFields();
    ticks.note({ s: box("checkbox", "on"), 0: "" });
    ticks.clear();
    expect(ticks.has("on")).toBe(false);
  });
});
