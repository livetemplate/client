import { attachEvents, type Act, type Events, type Page } from "../events/attach";
import { isClickOfKey } from "../events/gesture";
import { choose, click, composing, fire, key, leave, press, type } from "./helpers/user";

let root: HTMLElement;
let events: Events;
let end: AbortController;
let sent: Act[];
let rules: string[];
let confirm: jest.SpyInstance;
/** The submits that the browser would send. */
let posted: string[];

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<T>(selector)!;
const actions = () => sent.map(({ action }) => action);
const data = () => sent.map((act) => act.data);
const wait = (ms: number) => jest.advanceTimersByTime(ms);
const answer = (yes: boolean) => confirm.mockImplementation(() => yes);

function page(html: string, more: Partial<Page> = {}): void {
  root.innerHTML = html;
  events = attachEvents(root, {
    send: (act) => void sent.push(act),
    signal: end.signal,
    decided: (rule) => rules.push(rule),
    ...more,
  });
}
const withChange = { hasChange: () => true };
const waits: Partial<Page> = { send: (act) => !!sent.push(act) };

const browser = (e: Event) => {
  if (e.defaultPrevented) return;
  posted.push((e as SubmitEvent).submitter?.id || (e.target as Element).id || "form");
  e.preventDefault(); // jsdom cannot load a page
  Object.defineProperty(e, "defaultPrevented", { value: false }); // for the page, it is a submit that goes
};

beforeEach(() => {
  jest.useFakeTimers();
  history.replaceState(null, "", "/here?a=1");
  localStorage.clear();
  document.body.innerHTML = `<div data-lvt-id="page"></div>`;
  root = $("[data-lvt-id]");
  end = new AbortController();
  [sent, rules, posted] = [[], [], []];
  confirm = jest.spyOn(window, "confirm").mockImplementation(() => true);
  window.addEventListener("submit", browser);
});

afterEach(() => {
  end.abort();
  window.removeEventListener("submit", browser);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("one act has one action", () => {
  const inRow = (html: string, more?: Partial<Page>) => page(`<ul><li id="row" lvt-on:click="open">${html}</li></ul>`, more);

  it("Delete in a form in a row", () => {
    inRow(`<form><button name="delete" value="5"><i>x</i></button></form>`);
    click($("i"));
    expect(actions()).toEqual(["delete"]);
    click($("#row"));
    expect(actions()).toEqual(["delete", "open"]);
  });

  it("a submit button with its own lvt-on:click", () => {
    page(`<form name="save"><input name="a" value="1"><button lvt-on:click="preview">x</button></form>`);
    click($("button"));
    expect(actions()).toEqual(["preview"]);
    expect(posted).toEqual([]);
  });

  it("a submit button whose lvt-on:click has the action of its form: only the submit, with the fields", () => {
    page(`<form name="save"><input name="a" value="1"><button name="saveDraft" lvt-on:click="save_draft">x</button></form>`);
    click($("button"));
    expect(sent).toMatchObject([{ action: "saveDraft", event: "submit", data: { a: "1" } }]);
  });

  it("Enter with a Preview button first saves, and the mouse and Space on Preview do not", () => {
    page(`<form name="save"><input name="a" value="1"><button id="p" lvt-on:click="preview">x</button><button>y</button></form>`);
    press($("input"), "Enter");
    expect(actions()).toEqual(["save"]);
    click($("#p"));
    press($("#p"), " ");
    press($("#p"), "Enter");
    expect(actions()).toEqual(["save", "preview", "preview", "preview"]);
  });

  it.each([
    ["in a row", `<label>Done <input type="checkbox" name="done"></label>`, ["open"]],
    ["with its own lvt-on:click", `<label lvt-on:click="toggle">Done <input type="checkbox" name="done"></label>`, ["toggle"]],
    ["of a text field", `<label>Name <input name="name"></label>`, ["open"]],
    ["of a disabled checkbox", `<label>Done <input type="checkbox" disabled></label>`, ["open"]],
    ["with a button in it", `<label>Done <input type="checkbox"><button name="help">?</button></label>`, ["help"], "button"],
    ["with for=", `<label for="far">Done</label><input type="checkbox" id="far" lvt-on:change="toggle">`, ["toggle"]],
  ])("a label %s", (_name, html, expected, target = "label") => {
    inRow(html);
    click($(target));
    expect(actions()).toEqual(expected);
  });

  it.each([
    ["lvt-on:change", `<input type="checkbox" name="done" lvt-on:change="toggle">`, {}, ["toggle"]],
    ["lvt-on:input", `<input type="checkbox" name="done" lvt-on:input="toggle">`, {}, ["toggle"]],
    ["Change()", `<input type="checkbox" name="done">`, withChange, ["change"]],
    ["lvt-on:click and Change()", `<input type="checkbox" name="done" lvt-on:click="toggle">`, withChange, ["toggle"]],
    ["nothing", `<input type="checkbox" name="done">`, {}, ["open"]],
  ])("a checkbox in a row with %s", (_name, html, more, expected) => {
    inRow(html, more);
    click($("input"));
    press($("input"), " ");
    expect(actions()).toEqual([...expected, ...expected]);
    expect($("input").checked).toBe(false);
  });

  it("a radio button in a row: its change, or the click for the row if it is on already", () => {
    inRow(`<label>a <input type="radio" name="p" value="1" checked lvt-on:change="pick"></label><input type="radio" name="p" value="2" lvt-on:change="pick">`);
    click($("[value='1']"));
    wait(0);
    expect(actions()).toEqual(["open"]);
    click($("[value='2']"));
    wait(0);
    click($("label"));
    wait(0);
    expect(actions()).toEqual(["open", "pick", "pick"]);
    click($("label"));
    press($("[value='1']"), " ");
    wait(0);
    expect(actions()).toEqual(["open", "pick", "pick", "open", "open"]);
  });

  it("a radio button whose change send refuses: the row gets nothing", () => {
    inRow(`<input type="radio" name="p" lvt-on:change="pick">`, { send: (act) => (sent.push(act), false) });
    click($("input"));
    wait(0);
    expect(actions()).toEqual(["pick"]);
  });

  it("a radio button that is on already, in a row with a question or in a page that cancels the click", () => {
    page(`<ul lvt-on:click="far"><li id="row" lvt-on:click="open" data-confirm="?"><input type="radio" name="p" checked lvt-on:change="pick"></li></ul>`);
    answer(false);
    click($("input"));
    wait(0);
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    $("#row").addEventListener("click", (e) => e.preventDefault());
    click($("input"));
    wait(0);
    expect(actions()).toEqual([]);
  });

  it("a select in a row, and an arrow key in it", () => {
    inRow(`<select name="level" lvt-on:change="set"><option>a<option>b</select>`);
    choose($("select"), "b");
    expect(sent).toMatchObject([{ action: "set", data: { level: "b" } }]);
    press($("select"), "ArrowDown");
    fire($("select"), new Event("change", { bubbles: true }));
    expect(actions()).toEqual(["set", "set"]);
  });

  it("a double click is not a part of its two clicks", () => {
    page(`<p lvt-on:click="pick" lvt-on:dblclick="edit">x</p>`);
    click($("p"));
    click($("p"), { detail: 2 });
    fire($("p"), new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    expect(actions()).toEqual(["pick", "pick", "edit"]);
  });

  it("a script of the page that clicks and submits makes acts of its own", () => {
    page(`<button id="all">x</button><button name="a">a</button><button name="b">b</button><form name="f"></form>`);
    $("#all").addEventListener("click", () => {
      $("[name=a]").click();
      $("[name=b]").click();
      $<HTMLFormElement>("form").requestSubmit();
    });
    click($("#all"));
    expect(actions()).toEqual(["a", "b", "f"]);
  });

  it("a script can send the form after the action of its button", () => {
    page(`<form name="save"><button lvt-on:click="check">x</button></form>`);
    click($("button"));
    wait(0);
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"));
    expect(actions()).toEqual(["check", "save"]);
  });
});

describe("an act that is dropped stays dropped", () => {
  const add = `<input name="t" lvt-on:keyup="add" lvt-key="Enter">`;

  it("by the throttle of the button: its submit does not go either", () => {
    page(`<form name="save"><button lvt-on:click="preview" lvt-mod:throttle="1000">x</button></form>`);
    click($("button"));
    click($("button"));
    expect([actions(), posted]).toEqual([["preview"], []]);
  });

  it.each([
    ["the submit", `<form name="add" onsubmit="return confirm('?')">${add}<button>x</button></form>`],
    ["the click", `<form name="add">${add}<button onclick="return confirm('?')">x</button></form>`],
    ["data-confirm", `<form name="add" data-confirm="?">${add}<button>x</button></form>`],
  ])("by No for %s of an Enter: its keyup sends nothing", (_name, html) => {
    answer(false);
    page(html);
    press($("input"), "Enter");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it("by a locked form: the keyup of the Enter sends nothing", () => {
    page(`<form name="add">${add}<fieldset><input name="b"></fieldset><button>x</button></form>`, waits);
    press($("input"), "Enter");
    press($("input"), "Enter");
    expect(actions()).toEqual(["add"]);
  });
});

describe("a script of the page cancels, checks and then sends the form itself", () => {
  /** Some steps later, but in the same task. */
  const later = async (act: () => void) => {
    for (let i = 0; i < 5; i++) await null;
    act();
  };
  const byMouse = () => click($("button"));
  const byEnter = () => press($("input"), "Enter");

  it.each([
    ["at the click", `<button>x</button>`, "click", byMouse],
    ["at the submit", `<button>x</button>`, "submit", byMouse],
    ["at the click of an Enter", `<button>x</button>`, "click", byEnter],
    ["at the submit of an Enter", `<button>x</button>`, "submit", byEnter],
    ["at the submit of an Enter without a button", ``, "submit", byEnter],
  ])("%s", async (_name, button, type, act) => {
    page(`<form name="save"><input name="a" value="1">${button}</form>`);
    let done = false;
    const checks: Promise<void>[] = [];
    root.addEventListener(type, (e) => {
      if (done) return;
      done = true;
      e.preventDefault();
      checks.push(later(() => $<HTMLFormElement>("form").requestSubmit(document.querySelector("button") ?? undefined)));
    });
    act();
    await checks[0];
    expect(actions()).toEqual(["save"]);
  });
});

describe("in a part of the page that stops each click, such as a dialog", () => {
  const inside = (html: string, more?: Partial<Page>) => page(`<div onclick="event.stopPropagation()">${html}</div>`, more);

  it.each([
    ["in a field", "input"],
    ["on the button", "button"],
  ])("a held Enter %s sends the form one time, and the next one sends it again", (_name, target) => {
    inside(`<form name="pay"><input name="a"><button>x</button></form>`);
    press($(target), "Enter", { times: 4 });
    expect([actions(), posted]).toEqual([["pay"], []]);
    press($(target), "Enter");
    expect(actions()).toEqual(["pay", "pay"]);
  });

  it("Enter in a field that names it: one action", () => {
    inside(`<form name="save"><input name="a" lvt-on:keydown="add" lvt-key="Enter"><button>x</button></form>`);
    press($("input"), "Enter");
    expect([actions(), posted]).toEqual([["add"], []]);
  });

  describe("and an element around it names the key of a button", () => {
    const step = (key: string, html: string, stops = "", on = "keydown") =>
      page(`<div lvt-on:${on}="next" lvt-key="${key}"><p ${stops}>${html}</p></div>`);
    const stops = `onclick="event.stopPropagation()"`;
    const details = `<button type="button" name="details">x</button>`;

    it.each([["Enter"], [" "]])("key %p: the element around it, one time", (name) => {
      step(name, details, stops);
      press($("button"), name);
      wait(0);
      expect(actions()).toEqual(["next"]);
    });

    it("Space with a keyup action around it", () => {
      step(" ", details, stops, "keyup");
      press($("button"), " ");
      wait(0);
      expect(actions()).toEqual(["next"]);
    });

    it.each([["Enter"], [" "]])("key %p, and the page lets the click through: only the button", (name) => {
      step(name, details);
      press($("button"), name, { times: 2 });
      wait(0);
      expect(actions()).toEqual(["details"]);
    });

    it("the browser does what the button says, because send gives it back: nobody gets the key", () => {
      const send = jest.fn(() => false);
      page(`<div lvt-on:keydown="next" lvt-key="Enter">${details}</div>`, { send });
      press($("button"), "Enter");
      wait(0);
      expect(send.mock.calls).toMatchObject([[{ action: "details" }]]);
    });

    it("a submit button whose form stays: only the browser says what is missing", () => {
      step("Enter", `<form name="save"><input required><button>x</button></form>`);
      press($("button"), "Enter");
      wait(0);
      expect(actions()).toEqual([]);
    });

    it("Space that stays down does nothing before its keyup", () => {
      step(" ", details);
      key($("button"), "keydown", { key: " " });
      fire($("button"), new KeyboardEvent("keypress", { key: " ", bubbles: true }));
      wait(1000);
      expect(actions()).toEqual([]);
    });

    it("a checkbox that sends its change: only the checkbox", () => {
      step(" ", `<input type="checkbox" name="c" lvt-on:change="tick">`, stops);
      const box = $<HTMLInputElement>("input");
      key(box, "keydown", { key: " " });
      key(box, "keyup", { key: " " });
      box.checked = true;
      fire(box, new Event("input", { bubbles: true }));
      fire(box, new Event("change", { bubbles: true }));
      wait(0);
      expect(actions()).toEqual(["tick"]);
    });

    it("the button waits for an answer: a second Enter goes to nobody", () => {
      step("Enter", `<button type="button" name="pay" lvt-mod:throttle="1000">x</button>`);
      press($("button"), "Enter");
      press($("button"), "Enter");
      wait(0);
      expect(actions()).toEqual(["pay"]);
    });
  });

  it("Enter with a Preview button first saves", () => {
    inside(`<form name="save"><input name="a"><button lvt-on:click="preview">x</button></form>`);
    press($("input"), "Enter");
    expect(actions()).toEqual(["save"]);
  });

  it("a click of the page that sends the form itself is a part of its key, one time", () => {
    page(`<form name="save"><input name="a"><button onclick="event.preventDefault(); this.form.requestSubmit(this)">x</button></form>`);
    press($("input"), "Enter", { times: 3 });
    expect(actions()).toEqual(["save"]);
  });

  it("a script can send the form while the key of its button is still down", () => {
    page(`<form name="save"><button lvt-on:click="check">x</button></form>`);
    $("button").focus();
    key($("button"), "keydown", { key: "Enter" });
    fire($("button"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    wait(0);
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"));
    expect(actions()).toEqual(["check", "save"]);
  });
});

describe("keys", () => {
  describe("that overlap", () => {
    const html = `<form name="add"><input name="t" lvt-on:keyup="add" lvt-key="Enter"></form>`;
    const enter = () => (key($("input"), "keydown", { key: "Enter" }), $<HTMLFormElement>("form").requestSubmit());

    it("an earlier key goes up while Enter is down", () => {
      page(html);
      key($("input"), "keydown", { key: "k" });
      enter();
      key($("input"), "keyup", { key: "k" });
      wait(5);
      key($("input"), "keyup", { key: "Enter" });
      expect(actions()).toEqual(["add"]);
    });

    it("the next key goes down before Enter goes up", () => {
      page(html);
      enter();
      key($("input"), "keydown", { key: "k" });
      wait(5);
      key($("input"), "keyup", { key: "Enter" });
      expect(actions()).toEqual(["add"]);
    });

    it("Space on a button with an action for the key", () => {
      page(`<div lvt-on:click="open"><b tabindex="0" lvt-on:keydown="key" lvt-key=" "><button>x</button></b></div>`);
      key($("button"), "keydown", { key: " " });
      key($("button"), "keydown", { key: "k" });
      key($("button"), "keyup", { key: " " });
      fire($("button"), new MouseEvent("click", { bubbles: true, detail: 0 }));
      expect(actions().length).toBe(1);
    });
  });

  it("the Enter of a composition can have a different name when it goes down", () => {
    page(`<input name="m" lvt-on:keyup="send" lvt-key="Enter">`);
    key($("input"), "keydown", { key: "Process", code: "Enter", keyCode: 229 });
    key($("input"), "keyup", { key: "Enter" });
    expect(sent).toEqual([]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["send"]);
  });

  it("Enter in a field that names it: one action, with the text", () => {
    page(`<form name="save"><input name="title" lvt-on:keydown="add" lvt-key="Enter"><button>x</button></form>`);
    type($("input"), "milk");
    press($("input"), "Enter");
    expect(sent).toMatchObject([{ action: "add", data: { title: "milk" }, field: $("input") }]);
    expect(posted).toEqual([]);
  });

  it("Enter in a field that names it for keyup: the same", () => {
    page(`<form name="save"><input name="title" lvt-on:keyup="find" lvt-key="Enter"><button>x</button></form>`);
    type($("input"), "milk");
    press($("input"), "Enter");
    expect(sent).toMatchObject([{ action: "find", data: { title: "milk" } }]);
    expect(posted).toEqual([]);
  });

  it.each(["keydown", "keyup"])("Enter for %s, if the form has the same action: only the submit", (event) => {
    page(`<form name="add"><input name="title" lvt-on:${event}="Add" lvt-key="Enter"><input name="more" value="1"><button>x</button></form>`);
    press($("input"), "Enter");
    expect(sent).toMatchObject([{ event: "submit", data: { title: "", more: "1" } }]);
  });

  it.each([
    ["a <textarea>", `<form name="add"><textarea name="t" lvt-on:keydown="add" lvt-key="Enter"></textarea><button>x</button></form>`],
    ["two fields without a button", `<form name="add"><input name="t" lvt-on:keydown="add" lvt-key="Enter"><input name="b"></form>`],
    ["a disabled button", `<form name="add"><input name="t" lvt-on:keydown="add" lvt-key="Enter"><button disabled>x</button></form>`],
    ["a date, which only some browsers count as a text", `<form name="add"><input name="t" lvt-on:keydown="add" lvt-key="Enter"><input type="date"></form>`],
  ])("Enter for the same action in a form with %s, where no submit comes: the key", (_name, html) => {
    page(html);
    const field = $("[name=t]");
    type(field, "x");
    if (field.tagName === "TEXTAREA") press(field, "Enter");
    else {
      fire(field, new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      fire(field, new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    }
    expect(sent).toMatchObject([{ event: "keydown", data: { t: "x" } }]);
  });

  it("a key that the element and the window name: the one of the element", () => {
    page(`<i lvt-on:window:keydown="close" lvt-key="Escape"></i><input lvt-on:keydown="clear" lvt-key="Escape">`);
    press($("input"), "Escape");
    press(document.body, "Escape");
    expect(actions()).toEqual(["clear", "close"]);
  });

  it("a field that listens to all keys, and the window names Escape: both", () => {
    page(`<i lvt-on:window:keydown="close" lvt-key="Escape"></i><p lvt-on:keydown="outer"><input lvt-on:keydown="look"></p>`);
    press($("input"), "Escape");
    expect(actions()).toEqual(["look", "close"]);
  });

  it("lvt-mod:skip-when-typing counts only on the window, as today", () => {
    page(`<i lvt-on:window:keydown="w" lvt-key="j" lvt-mod:skip-when-typing></i><p lvt-on:keydown="next" lvt-key="j" lvt-mod:skip-when-typing><input></p>`);
    press($("input"), "j");
    expect(actions()).toEqual(["next"]);
  });

  it("a field that listens to all keys, and an element around it that names Escape: both", () => {
    page(`<p lvt-on:keydown="close" lvt-key="Escape"><input lvt-on:keydown="look"></p>`);
    press($("input"), "Escape");
    press($("input"), "a");
    expect(actions()).toEqual(["look", "close", "look"]);
  });

  it.each([
    ["that the client sends", `<form name="save"><button>x</button></form>`, ["save", "seen"]],
    ["that the page cancels", `<form name="save" onsubmit="return false"><button>x</button></form>`, []],
    ["that the user refuses", `<form name="save" data-confirm="?"><button>x</button></form>`, [], false],
    ["that waits", `<form name="save" lvt-mod:debounce="100"><button>x</button></form>`, ["seen"]],
  ])("an element that listens to the submits of the window hears one %s", (_name, html, expected, yes = true) => {
    answer(yes);
    page(`<i lvt-on:window:submit="seen"></i>${html}`);
    click($("button"));
    expect(actions()).toEqual(expected);
  });

  it("an element that listens to the submits of the window does not stop them", () => {
    page(`<i lvt-on:window:submit="seen" data-id="1"></i>`, waits);
    window.removeEventListener("submit", browser);
    document.body.insertAdjacentHTML("beforeend", `<form id="other"></form>`);
    const submit = fire($("#other"), new Event("submit", { bubbles: true, cancelable: true }));
    expect([data(), submit.defaultPrevented]).toEqual([[{ id: "1" }], false]);
  });

  it("each element that listens to the window gets the event", () => {
    page(`<i lvt-on:window:keydown="a" lvt-key="j" data-id="1"></i><i lvt-on:window:keydown="b"></i><i lvt-on:window:resize="c"></i>`);
    press(document.body, "j");
    window.dispatchEvent(new Event("resize"));
    expect(actions()).toEqual(["a", "b", "c"]);
    expect(data()[0]).toEqual({ id: "1" });
  });

  it.each([
    ["a button", `<button name="delete">x</button>`, "button", ["delete"]],
    ["a checkbox", `<input type="checkbox" name="done" lvt-on:change="toggle">`, "input", ["toggle"]],
    ["a form", `<form name="rename"><input name="title"><button>x</button></form>`, "input", ["rename"]],
    ["a button without an action", `<button>x</button>`, "button", ["open"]],
    ["an <input type=image>", `<form name="rename"><input name="title"><input type="image"></form>`, "input", ["rename"]],
  ])("Enter and Space in a row that names both: %s in it is nearer", (_name, html, target, expected) => {
    page(`<div tabindex="0" lvt-on:keydown="open" lvt-key="${target === "input" && !html.includes("form") ? " " : "Enter"}">${html}</div>`);
    press($(target), html.includes("checkbox") ? " " : "Enter");
    expect(actions()).toEqual(expected);
  });

  it("Space on a button in a row that names it for keyup: the button", () => {
    page(`<div tabindex="0" lvt-on:keyup="open" lvt-key=" "><button name="delete">x</button></div>`);
    press($("button"), " ");
    expect(actions()).toEqual(["delete"]);
    press($("[tabindex]"), " ");
    expect(actions()).toEqual(["delete", "open"]);
  });

  it("Enter with an <input type=image> first saves, and its own click does not", () => {
    page(`<form name="save"><input name="a"><input type="image" lvt-on:click="zoom"><button>x</button></form>`);
    press($("input"), "Enter");
    expect(actions()).toEqual(["save"]);
    click($("[type=image]"));
    expect(actions()).toEqual(["save", "zoom"]);
  });

  it("Enter with a Preview button first, if the parser put the form beside its fields, as in a table", () => {
    page(`<form name="save"></form><input name="a"><button lvt-on:click="preview">x</button>`);
    const form = $<HTMLFormElement>("form");
    // jsdom does not do this part of the parser
    const fields = [$("input"), $<HTMLButtonElement>("button")];
    fields.forEach((el) => Object.defineProperty(el, "form", { value: form }));
    jest.spyOn(HTMLFormElement.prototype, "elements", "get").mockReturnValue(fields as any);
    key($("input"), "keydown", { key: "Enter" });
    fire($("button"), new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect([actions(), rules]).toEqual([[], expect.arrayContaining(["e1"])]);
  });

  it("Enter clicks the first button of the form, also if it is outside", () => {
    page(`<button form="f" name="first" type="submit">x</button><form id="f"><input name="a"><button name="second">y</button></form><button form="f" name="third">z</button>`);
    key($("input"), "keydown", { key: "Enter" });
    fire($("[name=first]"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    key($("input"), "keydown", { key: "Enter", repeat: true });
    fire($("[name=first]"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    expect(actions()).toEqual(["first"]);
  });

  it.each([
    ["an <input type=image>", `<input type="image">`],
    ["a slider", `<input type="range" name="r">`],
    ["an <input type=image> outside", ``, `<input type="image" form="f">`],
  ])("Enter in a field that names it, in a form with %s: one action", (_name, html, outside = "") => {
    page(`<form id="f" name="save"><input name="a" lvt-on:keydown="add" lvt-key="Enter">${html}</form>${outside}`);
    press($("input"), "Enter");
    expect([actions(), posted]).toEqual([["add"], []]);
  });

  describe("Enter in a form that some browsers do not send, and an element around it names Enter", () => {
    const step = (fields: string, more = "") =>
      page(`<div lvt-on:keydown="next" lvt-key="Enter" data-step="1"><form name="save" ${more}>${fields}</form></div>`);
    const radios = `<input type="radio" name="plan" value="a" checked><input type="radio" name="plan" value="b">`;

    it.each([
      ["a radio button", radios],
      ["a checkbox", `<input type="checkbox" name="c">`],
      ["a slider", `<input type="range" name="r">`],
      ["a date", `<input type="date" name="d">`],
    ])("%s: the element around it, one time", (_name, fields) => {
      step(fields);
      press($("input"), "Enter", { times: 3 });
      wait(0);
      expect(sent.map((act) => [act.action, act.data])).toEqual([["next", { step: "1" }]]);
      press($("input"), "Enter");
      wait(0);
      expect(actions()).toEqual(["next", "next"]);
    });

    it("a browser that sends it: only the form, also if the submit stops", () => {
      step(radios);
      key($("input"), "keydown", { key: "Enter" });
      fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
      $<HTMLFormElement>("form").requestSubmit();
      wait(0);
      key($("input"), "keyup", { key: "Enter" });
      wait(0);
      expect(actions()).toEqual(["save"]);
    });

    it("a browser that sends it, and the form belongs to the browser: only the form", () => {
      step(radios, "lvt-form:no-intercept");
      key($("input"), "keydown", { key: "Enter" });
      fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
      $<HTMLFormElement>("form").requestSubmit();
      wait(0);
      key($("input"), "keyup", { key: "Enter" });
      wait(0);
      expect([actions(), posted.length]).toEqual([[], 1]);
    });

    it("no keypress comes, for example from a keyboard on the screen: the element around it, at the keyup", () => {
      step(radios);
      key($("input"), "keydown", { key: "Enter" });
      key($("input"), "keyup", { key: "Enter" });
      wait(0);
      expect(actions()).toEqual(["next"]);
    });

    it("the page takes the key, so no submit comes: the element around it, at once", () => {
      step(`<input name="a" onkeydown="event.preventDefault()"><button>x</button>`);
      press($("input"), "Enter");
      expect(actions()).toEqual(["next"]);
    });
  });

  describe("Enter with a keyup that comes at a different field", () => {
    const move = (times = 1) => {
      for (let i = 0; i < times; i++) {
        key($("input"), "keydown", { key: "Enter", repeat: i > 0 });
        fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
        fire($("button"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      }
      $("#b").focus();
      key($("#b"), "keyup", { key: "Enter" });
      wait(0);
    };
    const form = (more = "", options: Partial<Page> = {}) => {
      page(`<form id="f" name="save" ${more}><input name="a" value="1" lvt-on:keyup="look" lvt-key="Enter"><input id="b" name="b"><button value="2">x</button></form>`, options);
    };

    it.each([1, 3])("the form goes, one time (%d keydown)", (times) => {
      form();
      move(times);
      expect(sent.map((act) => [act.action, act.data])).toEqual([["save", { a: "1", b: "", value: "2" }]]);
      expect(posted).toEqual([]);
    });

    it("a form of the browser goes there, and the page sees one submit", () => {
      form("lvt-form:no-intercept");
      let seen = 0;
      $("#f").addEventListener("submit", () => seen++);
      const requests = jest.spyOn(HTMLFormElement.prototype, "requestSubmit");
      move();
      expect([actions(), seen, requests.mock.calls.length]).toEqual([[], 1, 1]);
    });

    it("the page cancelled the submit: nothing goes", () => {
      form(`onsubmit="return false"`);
      move();
      expect(actions()).toEqual([]);
    });

    it("the window loses the focus while the key is down: the form goes", () => {
      form();
      key($("input"), "keydown", { key: "Enter" });
      fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
      fire($("button"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      expect(actions()).toEqual([]);
      window.dispatchEvent(new Event("blur"));
      expect(actions()).toEqual(["save"]);
    });
  });

  it("Enter for the action of its form, beside a date: one action in each browser", () => {
    page(`<form name="add"><input name="a" lvt-on:keydown="add" lvt-key="Enter"><input type="date" name="d"></form>`);
    press($("input"), "Enter"); // Chrome sends this form, and the HTML standard does not
    expect([actions(), posted]).toEqual([["add"], []]);
  });

  it("Enter beside a date in a form in a row that names it: the form", () => {
    page(`<div lvt-on:keydown="open" lvt-key="Enter"><form name="save"><input name="a"><input type="date" name="d"></form></div>`);
    press($("input"), "Enter");
    expect(actions()).toEqual(["save"]);
  });

  it("an element does not see its shortcut while the user types, with lvt-mod:skip-when-typing", () => {
    page(`<i lvt-on:window:keydown="next" lvt-key="j" lvt-mod:skip-when-typing></i><input id="t"><input id="c" type="checkbox">`);
    press($("#t"), "j");
    expect(actions()).toEqual([]);
    press($("#c"), "j");
    expect(actions()).toEqual(["next"]);
  });

  it("a combo keeps the browser from doing something with it", () => {
    page(`<form lvt-on:keydown="add" lvt-key="Mod+Enter"><input name="a" value="1"><button>x</button></form>`);
    press($("input"), "Enter", { ctrlKey: true });
    expect(sent).toMatchObject([{ action: "add", event: "keydown", data: { a: "1" } }]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["add", "submit"]);
  });

  it("Enter while the user composes a character sends nothing, also at its keyup", () => {
    page(`<input name="m" lvt-on:keydown="send" lvt-key="Enter"><i lvt-on:window:keyup="up" lvt-key="Enter"></i>`);
    press($("input"), "Enter", composing);
    press($("input"), "Enter", { keyCode: 229 }); // Safari ends the composition before the key
    expect(actions()).toEqual([]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["send", "up"]);
  });

  it("a held Enter sends a form one time, and the next Enter sends it again", () => {
    page(`<form name="post"><input name="m"><button>x</button></form>`);
    press($("input"), "Enter", { times: 4 });
    expect(actions()).toEqual(["post"]);
    expect(posted).toEqual([]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["post", "post"]);
  });

  it.each([
    ["Mod+Enter on a form", `<form lvt-on:keydown="add" lvt-key="Mod+Enter"><input></form>`, "input", "Enter", { ctrlKey: true }, 1],
    ["Enter on a button", `<button name="inc">x</button>`, "button", "Enter", {}, 1],
    ["an arrow key", `<input lvt-on:keydown="down" lvt-key="ArrowDown">`, "input", "ArrowDown", {}, 4],
    ["Space on a button", `<button name="inc">x</button>`, "button", " ", {}, 1],
  ])("holds %s", (_name, html, target, key, more, count) => {
    page(html);
    press($(target), key, { ...more, times: 4 });
    expect(sent.length).toBe(count);
  });

  it("only a click of the browser is the click of a key", () => {
    page(`<form><input><button id="a">a</button><button id="b">b</button></form>`);
    const key = { name: "Enter", target: $("input"), repeat: false, composing: false };
    const byEnter = { isTrusted: true, detail: 0, target: $("#a") };
    expect(isClickOfKey(byEnter, key)).toBe(true);
    expect(isClickOfKey({ ...byEnter, isTrusted: false }, key)).toBe(false);
    expect(isClickOfKey({ ...byEnter, detail: 1 }, key)).toBe(false);
    expect(isClickOfKey({ ...byEnter, target: $("#b") }, key)).toBe(false);
    expect(isClickOfKey(byEnter, { ...key, name: "a" })).toBe(false);
  });
});

describe("a submit button with its own lvt-on:click, and work for the browser", () => {
  const dialog = (button = "", form = "", more = "") =>
    page(`<form method="dialog" name="save" ${form}>${more}<button id="b" ${button} lvt-on:click="cancel">x</button></form>`);
  const signOut = (button = "", form = "", more: Partial<Page> = {}) =>
    page(`<form name="out" method="post" action="/logout" lvt-form:no-intercept ${form}><button id="b" name="all" value="1" ${button} lvt-on:click="bye">x</button></form>`, more);
  /** The actions, and how often the browser gets the form. */
  const result = () => (wait(0), [actions(), posted.length]);

  it.each([
    ["by mouse", () => click($("button"))],
    ["with Space", () => press($("button"), " ")],
    ["with Enter", () => press($("button"), "Enter")],
  ])("sends its action, and the dialog closes: %s", (_name, act) => {
    dialog();
    act();
    expect(result()).toEqual([["cancel"], 1]);
    act();
    expect(result()).toEqual([["cancel", "cancel"], 2]);
  });

  it.each([
    ["formmethod=dialog", `<form name="save"><button formmethod="dialog" lvt-on:click="cancel">x</button></form>`],
    ["the action on an icon in the button", `<form method="dialog"><button><i lvt-on:click="cancel">x</i></button></form>`],
    ["no-intercept", `<form lvt-form:no-intercept><button lvt-on:click="cancel">x</button></form>`],
    ["a different path", `<form method="post" action="/logout"><button lvt-on:click="cancel">x</button></form>`],
    ["GET", `<form action="/search"><input name="q"><button lvt-on:click="cancel">x</button></form>`],
    ["a different server", `<form name="pay" action="https://pay.example/"><button lvt-on:click="cancel">x</button></form>`],
  ])("the browser gets the form with %s", (_name, html) => {
    page(html);
    click(document.querySelector("i") ?? $("button"));
    expect(result()).toEqual([["cancel"], 1]);
  });

  it("a held Enter sends one action", () => {
    dialog();
    press($("button"), "Enter", { times: 3 });
    wait(0);
    expect(actions()).toEqual(["cancel"]);
  });

  it("the action goes before the browser sends the form, and the button still has its value", () => {
    const seen: unknown[] = [];
    signOut(`lvt-form:disable-with="Wait"`, "", { send: (act) => !!sent.push(act) });
    const see = () => seen.push([actions(), $<HTMLButtonElement>("button").disabled]);
    window.addEventListener("submit", see, { signal: end.signal });
    click($("button"));
    expect(seen).toEqual([[["bye"], false]]);
    expect(result()).toEqual([["bye"], 1]);
    expect($<HTMLButtonElement>("button").disabled).toBe(true);
  });

  it("before the connection, the browser does not send a form of the client", () => {
    page(`<form name="save"><button lvt-on:click="preview">x</button></form>`, { ready: () => false });
    click($("button"));
    expect(result()).toEqual([["preview"], 0]);
  });

  it("a private field keeps the form in the browser", () => {
    page(`<form action="/search"><input name="q" data-lvt-redact value="SECRET"><button lvt-on:click="track">x</button></form>`);
    click($("button"));
    expect(result()).toEqual([["track"], 0]);
  });

  it("a field that is not valid: only the action, as today", () => {
    dialog("", "", `<input required>`);
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
  });

  it("if the page cancels the click, nothing goes", () => {
    dialog(`onclick="return false"`);
    click($("button"));
    signOut(`onclick="return false"`);
    press($("button"), "Enter");
    expect(result()).toEqual([[], 0]);
  });

  it.each([
    ["the submit", `onsubmit="return false"`],
    ["the submit, and also stops it", `onsubmit="event.preventDefault(); event.stopPropagation()"`],
  ])("if the page cancels %s, the action goes, and the browser gets no form", (_name, form) => {
    dialog("", form);
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
    signOut("", form);
    press($("button"), "Enter");
    expect(result()).toEqual([["cancel", "bye"], 0]);
  });

  it("the page cancels the submit and clicks on the button itself: two acts", () => {
    signOut();
    $("form").addEventListener("submit", (e) => (e.preventDefault(), setTimeout(() => $("button").click(), 40)), { once: true });
    click($("button"));
    wait(40);
    expect(result()).toEqual([["bye", "bye"], 1]);
  });

  it("if a listener of the window cancels the click last, nothing goes", () => {
    dialog();
    window.addEventListener("click", (e) => e.preventDefault(), { signal: end.signal });
    click($("button"));
    expect(result()).toEqual([[], 0]);
  });

  it("the page cancelled the last submit, and now a field is not valid: the action goes", () => {
    dialog("", "", `<input>`);
    $("form").addEventListener("submit", (e) => e.preventDefault(), { once: true });
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
    $("input").required = true;
    click($("button"));
    expect(result()).toEqual([["cancel", "cancel"], 0]);
  });

  it("if the page only stops the submit, the action still goes", () => {
    dialog("", `onsubmit="event.stopPropagation()"`);
    click($("button"));
    wait(0);
    expect(actions()).toEqual(["cancel"]);
  });

  it.each([
    ["the button", `data-confirm="?"`, ""],
    ["the form", "", `data-confirm="?"`],
    ["both", `data-confirm="a"`, `data-confirm="b"`],
  ])("data-confirm on %s asks one time, and No stops both", (_name, button, form) => {
    signOut(button, form);
    answer(false);
    click($("button"));
    expect(result()).toEqual([[], 0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    click($("button"));
    expect(result()).toEqual([["bye"], 1]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a sign-out", signOut],
    ["a sign-out that stops its submit", () => signOut("", `onsubmit="event.stopPropagation()"`)],
    ["a dialog", dialog],
    ["a dialog that stops its submit", () => dialog("", `onsubmit="event.stopPropagation()"`)],
  ])("the page cancels the submit of %s, checks, and sends the form with this button itself: one action", (_name, show) => {
    show();
    let checked = false;
    $("form").addEventListener("submit", (e) => {
      if (checked) return;
      e.preventDefault();
      setTimeout(() => ((checked = true), $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"))), 50);
    });
    click($("button"));
    expect(result()).toEqual([[expect.any(String)], 0]);
    wait(50);
    expect(actions()).toHaveLength(1);
  });

  it("the page cancels and stops the submit of a dialog, and later sends the form with this button: one action", () => {
    dialog();
    $("form").addEventListener("submit", (e) => (e.preventDefault(), e.stopPropagation()), { once: true });
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"));
    expect(result()).toEqual([["cancel"], 1]);
  });

  it("by Enter, in an element that names it for keyup: the action, and the browser gets the form", () => {
    page(`<form name="out" lvt-form:no-intercept><p lvt-on:keyup="look" lvt-key="Enter"><button lvt-on:click="bye">x</button></p></form>`);
    press($("button"), "Enter");
    expect(result()).toEqual([["bye"], 1]);
  });

  it("the page cancels one time, the next click goes, and then a script sends the form: no third action", () => {
    signOut();
    $("form").addEventListener("submit", (e) => e.preventDefault(), { once: true });
    click($("button"));
    expect(result()).toEqual([["bye"], 0]);
    click($("button"));
    expect(result()).toEqual([["bye", "bye"], 1]);
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"));
    expect(result()).toEqual([["bye", "bye"], 2]);
  });

  it("the throttle drops the action, but the dialog still closes", () => {
    dialog(`lvt-mod:throttle="1000"`);
    click($("button"));
    click($("button"));
    expect(result()).toEqual([["cancel"], 2]);
  });

  it("with a debounce, the dialog closes now and the action goes later", () => {
    dialog(`lvt-mod:debounce="100"`);
    click($("button"));
    expect(result()).toEqual([[], 1]);
    wait(100);
    expect(actions()).toEqual(["cancel"]);
  });

  it("the typed text goes first, and stays if the page cancels", () => {
    const text = `<textarea name="note" lvt-on:input="draft" lvt-mod:debounce="300"></textarea>`;
    dialog("", "", text);
    type($("textarea"), "a");
    click($("button"));
    expect(result()).toEqual([["draft", "cancel"], 1]);
    sent = [];
    dialog(`onclick="return false"`, "", text);
    type($("textarea"), "b");
    click($("button"));
    expect(result()).toEqual([[], 1]);
    wait(300);
    expect(data()).toEqual([{ note: "b" }]);
  });

  it("a button with type=submit and commandfor sends its form, also in a row", () => {
    page(`<ul><li lvt-on:click="open"><form name="save"><button type="submit" commandfor="d" command="show-modal">x</button></form></li></ul>`);
    click($("button"));
    expect(result()).toEqual([["save"], 0]);
  });

  it("a form with action=javascript: stays with the client", () => {
    page(`<form action="javascript:void(0)"><input name="q" value="a"><button>x</button></form>`);
    click($("button"));
    expect(result()).toEqual([["submit"], 0]);
  });
});

describe("push-to-talk: keydown and keyup", () => {
  const talk = (tag = "div", keys = `lvt-key=" "`, more = "") =>
    page(`<${tag} id="t" tabindex="0" lvt-on:keydown="start" lvt-on:keyup="stop" ${keys} ${more}><i tabindex="0" id="in"></i></${tag}>`);
  const el = () => $("#t");

  it.each([
    ["div", "ArrowUp", 3],
    ["div", " ", 3],
    ["div", "Enter", 1],
    ["button", "ArrowUp", 3],
    ["button", " ", 3],
    ["button", "Enter", 1],
    [`button name="talk"`, " ", 3],
    [`button name="talk"`, "Enter", 1],
  ])("a %s with the key %j, held", (tag, name, starts) => {
    talk(tag, `lvt-key="${name}"`);
    press(el(), name, { times: 3 });
    expect(actions()).toEqual([...Array(starts).fill("start"), "stop"]);
  });

  it("on a form with Mod+Enter", () => {
    talk("form", `lvt-key="Mod+Enter"`);
    press($("#in"), "Enter", { ctrlKey: true, times: 3 });
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("the modifier goes up first", () => {
    talk("div", `lvt-key="Mod+k"`);
    key(el(), "keydown", { key: "k", ctrlKey: true });
    key(el(), "keyup", { key: "k" });
    expect(actions()).toEqual(["start", "stop"]);
  });

  it.each(["i", "button"])("the focus moves in the element, to <%s>", (tag) => {
    talk();
    $("#in").outerHTML = `<${tag} id="in" name="other" tabindex="0"></${tag}>`;
    key(el(), "keydown", { key: " " });
    key($("#in"), "keyup", { key: " " });
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("the window loses the focus, and the key goes up here, after its modifier", () => {
    talk("div", `lvt-key="Mod+k"`);
    key(el(), "keydown", { key: "k", ctrlKey: true });
    window.dispatchEvent(new Event("blur"));
    key(el(), "keyup", { key: "k" });
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("the keyboard takes only the keyup for a character", () => {
    talk();
    key(el(), "keydown", { key: " " });
    key(el(), "keyup", { key: " ", keyCode: 229 });
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("the keyup went to a different window: a later key in a text field does not stop again", () => {
    page(`<i lvt-on:window:keydown="start" lvt-on:window:keyup="stop" lvt-key=" " lvt-mod:skip-when-typing></i><b tabindex="0"></b><input>`);
    key($("b"), "keydown", { key: " " });
    window.dispatchEvent(new Event("blur"));
    press($("input"), " ");
    expect(actions()).toEqual(["start"]);
  });

  it("on the window, the focus moves to a field, also to one that takes the key", () => {
    page(`<i lvt-on:window:keydown="start" lvt-on:window:keyup="stop" lvt-key=" " lvt-mod:skip-when-typing></i>
      <b tabindex="0"></b><input id="a"><input id="k" lvt-on:keyup="own" lvt-key=" ">`);
    for (const [selector, expected] of [["#a", ["start", "stop"]], ["#k", ["start", "own", "stop"]]] as const) {
      sent = [];
      $("b").focus();
      key($("b"), "keydown", { key: " " });
      $(selector).focus();
      key($(selector), "keyup", { key: " " });
      expect(actions()).toEqual(expected);
      $("b").focus();
    }
  });

  it("with a throttle, no start goes after the stop", () => {
    talk("div", `lvt-key="ArrowUp"`, `lvt-mod:throttle="100"`);
    press(el(), "ArrowUp", { times: 4 });
    wait(500);
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("with a debounce, both go after the pause", () => {
    talk("div", `lvt-key="ArrowUp"`, `lvt-mod:debounce="100"`);
    press(el(), "ArrowUp");
    wait(100);
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("the last action of a different event still goes after its throttle", () => {
    talk("div", `lvt-key=" "`, `lvt-on:mousemove="move" lvt-mod:throttle="100"`);
    for (let i = 0; i < 2; i++) fire(el(), new MouseEvent("mousemove", { bubbles: true }));
    press(el(), " ");
    wait(100);
    expect(actions()).toEqual(["move", "start", "stop", "move"]);
  });

  it("a keyup without its keydown here has no action after a click of the key", () => {
    page(`<div lvt-on:keyup="row" lvt-key="Enter"><button name="delete">x</button></div>`);
    press($("button"), "Enter");
    expect(actions()).toEqual(["delete"]);
  });

  describe("on two elements", () => {
    const two = (inner: string) =>
      page(`<div lvt-on:keyup="stop" lvt-key=" "><${inner} id="t" tabindex="0" lvt-on:keydown="start" lvt-key=" "></${inner.split(" ")[0]}></div>`);

    it.each(["b", "button", `button name="other"`])("the keydown on <%s>, and the keyup around it", (inner) => {
      two(inner);
      press(el(), " ", { times: 2 });
      expect(actions()).toEqual(["start", "start", "stop"]);
    });

    it("the window loses the focus while the key is down, and the key goes up here", () => {
      two("b");
      key(el(), "keydown", { key: " " });
      window.dispatchEvent(new Event("blur"));
      key(el(), "keyup", { key: " " });
      expect(actions()).toEqual(["start", "stop"]);
    });

    it("no start of a throttle goes after the stop", () => {
      page(`<div lvt-on:keyup="stop" lvt-key="ArrowUp"><b id="t" tabindex="0" lvt-on:keydown="start" lvt-key="ArrowUp" lvt-mod:throttle="100"></b></div>`);
      press(el(), "ArrowUp", { times: 4 });
      wait(500);
      expect(actions()).toEqual(["start", "stop"]);
    });

    it("the nearest element with the key gets the keyup", () => {
      page(`<p lvt-on:keyup="far" lvt-key=" "><i lvt-on:keyup="stop" lvt-key=" "><b id="t" tabindex="0" lvt-on:keydown="start" lvt-key=" "></b></i></p>`);
      press(el(), " ");
      expect(actions()).toEqual(["start", "stop"]);
    });

    it("an element that only listens to the keydown gives the submit of an Enter no second action", () => {
      page(`<div lvt-on:keyup="row" lvt-key="Enter"><form name="save" lvt-on:keydown="seen"><input name="t"><button>x</button></form></div>`);
      press($("input"), "Enter");
      expect(actions()).toEqual(["seen", "save"]);
    });
  });
});

describe("a keyboard on the screen, and one that composes", () => {
  /** A letter in Chrome on Android: no name, 229, and the first one goes down before the composition. */
  const letter = (el: Element, isFirst: boolean) => {
    key(el, "keydown", { key: "Unidentified", code: "", keyCode: 229, isComposing: !isFirst });
    key(el, "keyup", { key: "Unidentified", code: "", keyCode: 229, isComposing: true });
  };
  /** Its Enter while the word is still open: a real key, with `isComposing`. */
  const androidEnter = { isComposing: true, keyCode: 13 };

  it.each(["keydown", "keyup"])("Android: %s without lvt-key gets each letter, also on the window", (name) => {
    page(`<i lvt-on:window:${name}="all"></i><input lvt-on:${name}="typing">`);
    letter($("input"), true);
    letter($("input"), false);
    expect(actions()).toEqual(["typing", "all", "typing", "all"]);
  });

  it.each(["keydown", "keyup"])("Android: Enter sends the action for %s, and no letter does", (name) => {
    page(`<input name="q" value="hi" lvt-on:${name}="send" lvt-key="Enter">`);
    letter($("input"), true);
    press($("input"), "Enter", androidEnter);
    expect(sent).toMatchObject([{ action: "send", data: { q: "hi" } }]);
  });

  it("Android: Enter sends the form", () => {
    page(`<form name="post"><input name="q"><button>x</button></form>`);
    press($("input"), "Enter", androidEnter);
    expect(actions()).toEqual(["post"]);
  });

  it.each(["keydown", "keyup"])("Japanese: the Enter that takes the character is no Enter for %s", (name) => {
    page(`<i lvt-on:window:${name}="w" lvt-key="Enter"></i><input name="q" lvt-on:${name}="send" lvt-key="Enter">`);
    press($("input"), "Enter", composing);
    press($("input"), "Enter", { keyCode: 229 }); // Safari ended the composition before the key
    expect(sent).toEqual([]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["send"]);
  });

  it("the window loses the focus while the user composes, and then a real Enter goes up here", () => {
    page(`<input lvt-on:keyup="send" lvt-key="Enter">`);
    key($("input"), "keydown", { key: "Enter", ...composing });
    window.dispatchEvent(new Event("blur"));
    key($("input"), "keyup", { key: "Enter" });
    expect(actions()).toEqual(["send"]);
  });

  it("without lvt-key, a held Enter gives each event", () => {
    page(`<input lvt-on:keydown="typing">`);
    press($("input"), "Enter", { times: 3 });
    expect(actions()).toEqual(["typing", "typing", "typing"]);
  });
});

describe("data-lvt-redact on a form", () => {
  const html = `<form id="f" data-lvt-redact><input name="diag"><input type="checkbox" name="ill"></form>
    <input id="far" form="f" name="far"><input name="other">`;

  it("Change() gets none of its fields, also not one with form=", () => {
    page(html, withChange);
    for (const el of Array.from(root.querySelectorAll<HTMLInputElement>("input:not([type])"))) type(el, "x");
    click($("[name=ill]"));
    wait(1000);
    expect(data()).toEqual([{ other: "x" }]);
  });

  it("a mark that an update adds later counts too", () => {
    page(`<form id="f"><input name="diag"></form>`, withChange);
    $("#f").setAttribute("data-lvt-redact", "");
    type($("input"), "x");
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("no value of it goes into the address", () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    page(`<form action="/search" data-lvt-redact><input name="q" value="SECRET"><button>x</button></form>`);
    click($("button"));
    expect(posted).toEqual([]);
    expect(actions()).toEqual(["submit"]);
  });
});

describe("Enter that moves the focus", () => {
  it.each([
    ["to a button", `<button name="yes" id="to">y</button>`],
    ["to a submit button", `<form name="yes"><button id="to">y</button></form>`],
    ["to a submit button in a dialog that stops clicks", `<div onclick="event.stopPropagation()"><form name="yes"><button id="to">y</button></form></div>`],
    ["to a field in a form", `<form name="yes"><input id="to"><button>y</button></form>`],
    ["to a field in a form without a button", `<form name="yes"><input id="to"></form>`],
  ])("%s: one action, and the next Enter is a new act", (_name, html) => {
    page(`<input id="i" lvt-on:keydown="add" lvt-key="Enter">${html}`, {
      send: (act) => (sent.push(act), act.action === "add" ? $("#to").focus() : undefined),
    });
    press($("#i"), "Enter");
    expect(actions()).toEqual(["add"]);
    press($("#to"), "Enter");
    expect(actions()).toEqual(["add", "yes"]);
  });

  it("the user holds it: still one action", () => {
    page(`<input id="i" lvt-on:keydown="add" lvt-key="Enter"><button name="yes" id="to">y</button>`, {
      send: (act) => (sent.push(act), $("#to").focus()),
    });
    press($("#i"), "Enter", { times: 4 });
    expect(actions()).toEqual(["add"]);
  });

  it("if only the page used the Enter, the button acts one time", () => {
    page(`<input id="i"><button name="yes" id="to">y</button>`);
    $("#i").addEventListener("keydown", () => $("#to").focus());
    press($("#i"), "Enter");
    expect(actions()).toEqual(["yes"]);
  });

  it("into a form whose first button is Preview: it saves", () => {
    page(`<input id="i"><form name="save"><input id="to"><button lvt-on:click="preview">p</button></form>`);
    $("#i").addEventListener("keydown", () => $("#to").focus());
    press($("#i"), "Enter");
    expect(actions()).toEqual(["save"]);
  });
});

describe("what waits or is locked", () => {
  const pay = `<form id="f" name="pay"><fieldset><input name="a" value="1"><button id="in">x</button></fieldset></form><button id="out" form="f" name="other">y</button>`;

  it("while a <fieldset> is locked, each other submit of its form is dropped", () => {
    page(pay, waits);
    click($("#in"));
    expect($<HTMLFieldSetElement>("fieldset").disabled).toBe(true);
    expect($("form").getAttribute("aria-busy")).toBe("true");
    click($("#out"));
    expect(actions()).toEqual(["pay"]);
    expect(posted).toEqual([]);
    events.end(sent[0].id, { success: false, errors: { a: "no" } });
    click($("#out"));
    expect(sent.map((act) => [act.action, act.data])).toEqual([["pay", { a: "1" }], ["other", { a: "1" }]]);
  });

  it("with only disable-with, Cancel works, and a second Save is dropped, also after Cancel", () => {
    page(`<form><input name="t" value="x"><button name="save" lvt-form:disable-with="Saving">Save</button><button name="cancel">Cancel</button></form>`, waits);
    click($("[name=save]"));
    expect($("[name=save]").textContent).toBe("Saving");
    click($("[name=cancel]"));
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("[name=save]"));
    expect(actions()).toEqual(["save", "cancel"]);
    expect(posted).toEqual([]);
    sent.forEach(({ id }) => events.end(id, "lost"));
    click($("[name=save]"));
    expect(actions()).toEqual(["save", "cancel", "save"]);
  });

  it("a form without a <fieldset> sends each click, as a chat needs it", () => {
    page(`<form name="post"><input name="m"><button>x</button></form>`, waits);
    click($("button"));
    click($("button"));
    expect(actions()).toEqual(["post", "post"]);
  });

  describe("a <fieldset> that does not hold the typed field, as in a chat with options", () => {
    const chat = (more = "", form = "") =>
      page(`<form name="post" ${form}><input id="m" name="m"><button>s</button><fieldset ${more}><input type="checkbox" name="opt" checked><input name="to" value="all"></fieldset></form>`, waits);

    it("a new text sends the form again, also with the fields that the client locked", () => {
      chat();
      type($("#m"), "ok");
      press($("#m"), "Enter");
      press($("#m"), "Enter");
      expect(actions()).toEqual(["post"]);
      type($("#m"), "ok"); // the same message two times
      press($("#m"), "Enter");
      press($("#m"), "Enter");
      expect(data()).toEqual([{ m: "ok", opt: true, to: "all" }, { m: "ok", opt: true, to: "all" }]);
      expect($<HTMLFieldSetElement>("fieldset").disabled).toBe(true);
      events.end(sent[0].id, { success: true, errors: {} });
      expect($("#m").value).toBe("ok");
      events.end(sent[1].id, { success: true, errors: {} });
      expect([$("#m").value, $<HTMLFieldSetElement>("fieldset").disabled]).toEqual(["", false]);
    });

    it("three messages have the fields, and the <fieldset> stays locked while one waits for a pause", () => {
      chat("", `lvt-mod:debounce="100"`);
      for (const text of ["a", "b", "c"]) {
        type($("#m"), text);
        press($("#m"), "Enter");
        expect($<HTMLFieldSetElement>("fieldset").disabled).toBe(text !== "a");
        wait(100);
        if (text === "b") events.end(sent[0].id, "lost");
      }
      expect(data()).toEqual(["a", "b", "c"].map((m) => ({ m, opt: true, to: "all" })));
    });

    it("the server locked it: its fields do not go", () => {
      chat("disabled");
      for (const text of ["a", "b"]) {
        type($("#m"), text);
        press($("#m"), "Enter");
      }
      expect(data()).toEqual([{ m: "a" }, { m: "b" }]);
    });

    it("a text in a different form changes nothing", () => {
      page(`<form name="post"><input name="m"><button>s</button><fieldset></fieldset></form><form><input id="o"></form>`, waits);
      click($("button"));
      type($("#o"), "x");
      click($("button"));
      expect(actions()).toEqual(["post"]);
    });
  });

  describe("a button with disable-with and the focus", () => {
    /** The browser takes the focus away from a disabled element. */
    const lock = () => {
      const other = document.body.appendChild(document.createElement("input"));
      other.focus();
      other.remove();
    };

    it.each([
      ["outside a form", `<button name="inc" lvt-form:disable-with="Wait">+1</button>`],
      ["in a form", `<form><button name="inc" lvt-form:disable-with="Wait">+1</button></form>`],
    ])("%s: it gets its focus back after the answer, and this is no act", (_name, html) => {
      page(`<p lvt-on:focusin="near">${html}</p>`, waits);
      $("button").setAttribute("lvt-on:focus", "focus");
      events.scan($("p"));
      press($("button"), "Enter");
      lock();
      expect(document.activeElement).toBe(document.body);
      sent = sent.filter((act) => act.action === "inc");
      events.end(sent[0].id, { success: true, errors: {} });
      expect(document.activeElement).toBe($("button"));
      expect(actions()).toEqual(["inc"]);
    });

    it("not if the user went to a different element", () => {
      page(`<button name="inc" lvt-form:disable-with="Wait">+1</button><input>`, waits);
      press($("button"), "Enter");
      lock();
      $("input").focus();
      events.end(sent[0].id, { success: true, errors: {} });
      expect(document.activeElement).toBe($("input"));
    });

    it("only a click locks it: a push-to-talk button still gets its keyup", () => {
      page(`<button lvt-on:focus="focus" lvt-on:mouseenter="hover" lvt-on:keydown="start" lvt-on:keyup="stop" lvt-key=" " lvt-form:disable-with="Wait">x</button>`, waits);
      fire($("button"), new MouseEvent("mouseenter"));
      press($("button"), " ");
      expect(actions()).toEqual(["hover", "focus", "start", "stop"]);
      expect($<HTMLButtonElement>("button").disabled).toBe(false);
    });

    it("of two buttons, only the last one", () => {
      page(`<button name="a" lvt-form:disable-with="Wait">a</button><button name="b" lvt-form:disable-with="Wait">b</button>`, waits);
      click($("[name=a]"));
      lock();
      click($("[name=b]"));
      lock();
      events.end(sent[0].id, { success: true, errors: {} });
      expect(document.activeElement).toBe(document.body);
      events.end(sent[1].id, "lost");
      expect(document.activeElement).toBe($("[name=b]"));
    });
  });

  it("a button outside a form with disable-with", () => {
    page(`<button name="pay" lvt-form:disable-with="Wait">Pay</button>`, waits);
    click($("button"));
    click($("button"));
    fire($("button"), new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(actions()).toEqual(["pay"]);
    expect([$("button").textContent, $<HTMLButtonElement>("button").disabled]).toEqual(["Wait", true]);
    events.end(sent[0].id, { success: true, errors: {} });
    expect([$("button").textContent, $<HTMLButtonElement>("button").disabled]).toEqual(["Pay", false]);
    expect($("button").hasAttribute("aria-busy")).toBe(false);
  });

  it("an act that ends inside send locks nothing", () => {
    page(pay, { send: (act) => (events.end(act.id, "lost"), true) });
    click($("#in"));
    expect($<HTMLFieldSetElement>("fieldset").disabled).toBe(false);
    expect($("form").hasAttribute("aria-busy")).toBe(false);
  });

  it("the answer reaches the form, and one of a lost act only opens it", () => {
    page(pay, waits);
    const seen: string[] = [];
    for (const name of ["lvt:pending", "lvt:done", "lvt:success", "lvt:error"]) $("form").addEventListener(name, () => seen.push(name));
    click($("#in"));
    events.end(sent[0].id, "lost");
    expect(seen).toEqual(["lvt:pending"]);
    click($("#in"));
    events.end(sent[1].id, { success: true, errors: {} });
    expect(seen).toEqual(["lvt:pending", "lvt:pending", "lvt:done", "lvt:success"]);
  });

  it("lvt:pending comes before send, with the data and not the private value. An automatic save has none", () => {
    page(`<form name="f"><input name="a" data-lvt-redact lvt-on:input="look"><button name="go">x</button></form>`);
    const seen: unknown[] = [];
    $("form").addEventListener("lvt:pending", (e) => seen.push((e as CustomEvent).detail, sent.length));
    type($("input"), "SECRET");
    click($("button"));
    expect(seen).toEqual([{ action: "go", submitter: "go", data: { a: { redacted: true, field: "a" } } }, 1]);
  });

  it("a form with method=dialog closes its dialog after send, also with formmethod", () => {
    page(`<dialog open><form name="a" method="dialog"><button id="x">x</button></form><form name="b"><button id="y" formmethod="dialog">y</button></form></dialog>`);
    const close = (($("dialog") as any).close = jest.fn());
    click($("#x"));
    click($("#y"));
    expect(actions()).toEqual(["a", "b"]);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("data-confirm", () => {
  it.each([
    ["before the connection", `<form name="delete" method="post" data-confirm="Sure?"><button>x</button></form>`, { ready: () => false }],
    ["with no-intercept", `<form name="delete" action="/x" lvt-form:no-intercept data-confirm="Sure?"><button>x</button></form>`, {}],
    ["on the submit button", `<form name="delete"><button data-confirm="Sure?">x</button></form>`, {}],
    ["on a button outside a form", `<button name="delete" data-confirm="Sure?">x</button>`, {}],
    ["on an element with lvt-on:click", `<p lvt-on:click="delete" data-confirm="Sure?"><button>x</button></p>`, {}],
    ["on the button of a form with its own click", `<form><button lvt-on:click="delete" data-confirm="Sure?">x</button></form>`, {}],
  ])("%s: No sends nothing, also with the keyboard, and Yes asks one time", (_name, html, more) => {
    answer(false);
    page(html, more);
    click($("button"));
    press($("button"), "Enter");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect([sent, posted]).toEqual([[], []]);
    answer(true);
    click($("button"));
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(sent.length + posted.length).toBe(1);
  });

  it("No for a submit with Enter sends nothing", () => {
    answer(false);
    page(`<form name="delete" data-confirm="Sure?"><input name="a"><button>x</button></form>`);
    press($("input"), "Enter");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect([sent, posted]).toEqual([[], []]);
  });

  it("No also drops the same act that waits, and starts no throttle", () => {
    page(`<button name="delete" data-confirm="Sure?" lvt-mod:debounce="100">x</button><b lvt-on:click="b" data-confirm="?" lvt-mod:throttle="100"></b>`);
    click($("button"));
    answer(false);
    click($("button"));
    wait(500);
    click($("b"));
    expect(actions()).toEqual([]);
    answer(true);
    click($("b"));
    expect(actions()).toEqual(["b"]);
  });

  it("asks nothing for a click that is dropped", () => {
    page(`<button name="a" data-confirm="Sure?" lvt-mod:throttle="1000">x</button>`);
    click($("button"));
    click($("button"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual(["a"]);
  });

  it("does not ask for the row if the button in it gets the click", () => {
    page(`<p lvt-on:click="open" data-confirm="Open?"><button name="delete">x</button><label><input type="checkbox" lvt-on:change="toggle">y</label></p>`);
    click($("button"));
    click($("label"));
    expect(confirm).not.toHaveBeenCalled();
    expect(actions()).toEqual(["delete", "toggle"]);
  });

  it("asks for a link and a button with command, which have no action", () => {
    answer(false);
    page(`<a href="/x" data-confirm="Go?">x</a><button commandfor="d" data-confirm="Open?">y</button>`);
    expect(click($("a")).defaultPrevented).toBe(true);
    expect(click($("button")).defaultPrevented).toBe(true);
    expect(confirm.mock.calls).toEqual([["Go?"], ["Open?"]]);
  });
});

describe("a form that the browser sends", () => {
  const forms: [string, string][] = [
    ["with GET", `<form method="get" action="/search">FIELD<button id="b">x</button></form>`],
    ["to a different path", `<form method="post" action="/other">FIELD<button id="b">x</button></form>`],
    ["to a different server", `<form name="buy" method="post" action="https://pay.example/x">FIELD<button id="b" name="buy">x</button></form>`],
    ["with formaction", `<form method="post">FIELD<button id="b" formaction="/search" formmethod="get">x</button></form>`],
  ];
  it.each(forms)("%s", (_name, html) => {
    page(html.replace("FIELD", `<input name="q" value="a">`));
    click($("button"));
    expect([sent, posted]).toEqual([[], ["b"]]);
  });

  it.each(forms)("%s and a private field: the client sends only the sign of a value", (_name, html) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    page(html.replace("FIELD", `<input name="ssn" data-lvt-redact value="SECRET">`));
    click($("button"));
    expect(posted).toEqual([]);
    expect(data()).toEqual([{ ssn: { redacted: true, field: "ssn" } }]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["get", []],
    ["", []],
    ["post", ["f"]],
  ])("with no-intercept, a private field and method=%s: no value in the address", (method, expected) => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    page(`<form id="f" ${method && `method="${method}"`} lvt-form:no-intercept><input name="ssn" data-lvt-redact value="SECRET"></form>`);
    press($("input"), "Enter");
    expect(posted).toEqual(expected);
    expect(JSON.stringify(sent)).not.toContain("SECRET");
  });

  it.each([
    ["a name of the form", `<form name="find" method="get" action="/search"><button>x</button></form>`, ["find"]],
    ["a name of the button", `<form method="get"><button name="find">x</button></form>`, ["find"]],
    ["lvt-on:submit", `<form lvt-on:submit="find" method="get"><button>x</button></form>`, ["find"]],
    ["no method and no action", `<form><button>x</button></form>`, ["submit"]],
    ["the address of the page", `<form method="post" action="/here?b=2"><button>x</button></form>`, ["submit"]],
  ])("stays with the client with %s", (_name, html, expected) => {
    page(html);
    click($("button"));
    expect([actions(), posted]).toEqual([expected, []]);
  });

  it.each([
    ["/todos", "/todos/"],
    ["/todos/", "/todos"],
    ["/a%7Eb", "/a~b"],
    ["/index.html", "/"],
    ["/100%", "/100%"],
    ["/todos", "#"],
    ["/todos", "#top"],
  ])("on the page %s, the address %s is the same page", (path, action) => {
    history.replaceState(null, "", path);
    document.head.innerHTML = `<base href="/">`;
    page(`<form method="post" action="${action}"><input name="q" value="1"><button>x</button></form>`);
    click($("button"));
    document.head.innerHTML = "";
    expect([actions(), posted]).toEqual([["submit"], []]);
  });

  it("a script changes the address with pushState: the address of the start is still this page, and a third one is not", () => {
    history.replaceState(null, "", "/todos");
    page(`<form method="post" action="/todos"><button>x</button></form><form method="post" action="/other"><button id="b">x</button></form>`);
    history.pushState(null, "", "/todos/7");
    click($("button"));
    click($("#b"));
    expect([actions(), posted]).toEqual([["submit"], ["b"]]);
  });

  it("an element around a form with no-intercept hears its submit, beside the browser", () => {
    const form = `<form id="f" lvt-form:no-intercept><input name="a"><button lvt-on:click="own" id="own">x</button><button id="b">x</button></form>`;
    page(`<main lvt-on:submit="far"><div lvt-on:submit="saved" data-id="1">${form}</div></main>`);
    click($("#b"));
    expect(sent.map((act) => [act.action, act.data])).toEqual([["saved", { id: "1" }]]);
    click($("#own"));
    expect([actions(), posted]).toEqual([["saved", "own"], ["b", "own"]]);
    page(`<main lvt-on:submit="far"><form method="get" action="/search"><button>x</button></form></main>`);
    click($("button"));
    expect(posted).toHaveLength(3); // only no-intercept is a sign that the app looks at this submit itself
    page(`<main lvt-on:submit="far"><div lvt-on:submit="">${form}</div></main>`);
    click($("#b"));
    expect(actions()).toEqual(["saved", "own"]);
  });

  it("before the connection, the browser gets a form without a private field, and the client keeps the others", () => {
    page(`<form name="a"><button id="a">x</button></form><form name="b"><input name="s" data-lvt-redact><button id="b">x</button></form><button name="c"></button>`, { ready: () => false });
    click($("#a"));
    click($("#b"));
    click($("[name=c]"));
    expect([actions(), posted]).toEqual([["b", "c"], ["a"]]);
  });
});

describe("saves that wait", () => {
  const editor = `<input type="hidden" name="id" value="1"><textarea name="body" lvt-on:input="draft" lvt-mod:debounce="150" data-id="1"></textarea>`;
  const body = () => $<HTMLTextAreaElement>("[name=body]");
  /** An update shows a different record in the same elements. */
  const openRecord = () => {
    body().value = "text of record 2";
    body().setAttribute("data-id", "2");
  };

  it("go before the click that opens the next record, with the typed text", () => {
    page(`${editor}<a lvt-on:click="open">2</a>`, { send: (act) => (sent.push(act), act.action === "open" ? openRecord() : undefined) });
    type(body(), "last words");
    click($("a"));
    wait(1000);
    expect(sent.map((act) => [act.action, act.data])).toEqual([["draft", { body: "last words", id: "1" }], ["open", {}]]);
  });

  it("have the data of the event, and not of the end of the pause", () => {
    page(editor);
    type(body(), "for record 1");
    openRecord();
    wait(150);
    expect(data()).toEqual([{ body: "for record 1", id: "1" }]);
  });

  it.each([
    ["a submit of a different form", `<form name="cancel"><button id="x">x</button></form>`, () => click($("#x")), ["draft", "cancel"]],
    ["a key with lvt-key", `<i lvt-on:window:keydown="close" lvt-key="Escape"></i>`, () => press(body(), "Escape"), ["draft", "close"]],
    ["a choice", `<select name="s" lvt-on:change="show"><option>a<option>b</select>`, () => choose($("select"), "b"), ["draft", "show"]],
    ["a double click", `<p id="x" lvt-on:dblclick="edit"></p>`, () => fire($("#x"), new MouseEvent("dblclick", { bubbles: true })), ["draft", "edit"]],
    ["the pointer on a link", `<a id="x" href="/2">x</a>`, () => fire($("#x"), new MouseEvent("pointerdown", { bubbles: true })), ["draft"]],
    ["the keyboard on a link", `<a id="x" href="/2">x</a>`, () => press($("#x"), "Enter"), ["draft"]],
    ["a link in a different part of the page", ``, () => {
      document.body.insertAdjacentHTML("beforeend", `<a id="x" href="/2">x</a>`);
      fire($("#x"), new MouseEvent("pointerdown", { bubbles: true }));
    }, ["draft"]],
    ["a form of the browser", `<form method="get"><button id="x">x</button></form>`, () => click($("#x")), ["draft"]],
    ["pagehide", ``, () => window.dispatchEvent(new Event("pagehide")), ["draft"]],
    ["flush", ``, () => events.flush(), ["draft"]],
    ["a key without lvt-key", `<i lvt-on:window:keydown="key"></i>`, () => press(body(), "a"), ["key"]],
    ["a scroll", `<i lvt-on:window:scroll="pos"></i>`, () => window.dispatchEvent(new Event("scroll")), ["pos"]],
    ["the pointer over an element", `<i id="x" lvt-on:mouseenter="hover"></i>`, () => fire($("#x"), new MouseEvent("mouseenter")), ["hover"]],
    ["a click without an action", `<p id="x"></p>`, () => click($("#x")), []],
  ])("%s", (_name, html, act, expected) => {
    page(editor + html);
    type(body(), "a");
    act();
    expect(actions()).toEqual(expected);
    wait(1000);
    expect(actions().filter((action) => action === "draft").length).toBe(1);
  });

  it("are not necessary with a submit that has the field, or with Enter that has its text", () => {
    page(`<form name="save">${editor}</form><input name="q" lvt-on:keydown="go" lvt-key="Enter">`, withChange);
    type(body(), "all");
    $<HTMLFormElement>("form").requestSubmit();
    wait(1000);
    expect(sent.map((act) => [act.action, act.data.body])).toEqual([["save", "all"]]);
    type($("[name=q]"), "milk");
    press($("[name=q]"), "Enter");
    wait(1000);
    expect(actions()).toEqual(["save", "go"]);
  });

  it("go before a submit that was refused with No only at their own time", () => {
    answer(false);
    page(`<form name="save" data-confirm="?">${editor}<button>x</button></form>`);
    type(body(), "all");
    click($("button"));
    expect(actions()).toEqual([]);
    wait(150);
    expect(actions()).toEqual(["draft"]);
  });

  it("of a record that does not show any more go too, before the first text of the next one", () => {
    page(`<form name="save"><b data-key="1">${editor}</b><button>x</button></form>`);
    type(body(), "for record 1");
    openRecord();
    type(body(), "for record 2");
    expect(data()).toEqual([{ body: "for record 1", id: "1" }]);
    wait(150);
    expect(data().slice(1)).toEqual([{ body: "for record 2", id: "2" }]);
  });

  it.each([
    ["the id in the form", () => ($("[name=id]").value = "2")],
    ["the row", () => $("b").setAttribute("data-key", "2")],
    ["the text", () => (body().value = "of record 2")],
  ])("of a record that does not show any more go before the submit of the next one, which differs in %s", (_name, open) => {
    page(`<form name="save"><b data-key="1">${editor}</b><button>x</button></form>`);
    type(body(), "same");
    open();
    click($("button"));
    expect(actions()).toEqual(["draft", "save"]);
    expect(data()[0]).toEqual({ body: "same", id: "1" });
  });

  it("name the record of their event, also if the row shows a different one then", () => {
    page(`<li data-key="1"><input name="title"></li>`, withChange);
    type($("input"), "for one");
    $("li").setAttribute("data-key", "2");
    wait(300);
    expect(sent).toMatchObject([{ action: "change", data: { title: "for one" }, key: "1" }]);
  });

  describe("and a reset of the form", () => {
    const draft = `<input name="q" value="old" lvt-on:input="draft" lvt-mod:debounce="100">`;
    const form = (more = "") => `<form id="f">${draft}<button type="reset" ${more}>x</button></form>`;

    it.each([
      ["a click", () => click($("button"))],
      ["a script", () => $<HTMLFormElement>("form").reset()],
    ])("a text that the user threw away does not go out: %s", (_name, act) => {
      page(form());
      type($("input"), "gone");
      act();
      wait(1000);
      expect([sent, $("input").value]).toEqual([[], "old"]);
    });

    it("if an earlier text went out, the value of now goes, one time", () => {
      page(form());
      type($("input"), "gone");
      wait(100);
      type($("input"), "gone too");
      click($("button"));
      wait(1000);
      click($("button"));
      wait(1000);
      expect(data()).toEqual([{ q: "gone" }, { q: "old" }]);
    });

    it("if the field showed a value of the server since then, nothing goes", () => {
      page(form());
      type($("input"), "gone");
      wait(100);
      events.forget($("input"));
      click($("button"));
      wait(1000);
      expect(data()).toEqual([{ q: "gone" }]);
    });

    it("with Change() for each kind of field", () => {
      page(`<form id="f"><input type="checkbox" name="c"><input type="radio" name="r" value="1" checked><input type="radio" name="r" value="2">
        <select name="s"><option>a<option>b</select><button type="reset">x</button></form><input name="far" form="f">`, withChange);
      click($("[name=c]"));
      click($("[value='2']"));
      choose($("select"), "b");
      type($("[name=far]"), "x");
      wait(300);
      sent = [];
      click($("button"));
      wait(1000);
      expect(data()).toEqual([{ c: false }, { r: "1" }, { s: "a" }, { far: "" }]);
    });

    it("of two fields under one lvt-on:input of the form: one action", () => {
      page(`<form id="f" lvt-on:input="draft"><input name="a"><input name="b"><button type="reset">x</button></form>`);
      type($("[name=a]"), "1");
      type($("[name=b]"), "2");
      sent = [];
      click($("button"));
      wait(1000);
      expect(data()).toEqual([{ a: "", b: "" }]);
    });

    it("an event with this name at a different element changes nothing", () => {
      page(`<p>${draft}</p>`);
      type($("input"), "kept");
      fire($("p"), new Event("reset", { bubbles: true }));
      wait(1000);
      expect(data()).toEqual([{ q: "kept" }]);
    });

    it("that the page cancels changes nothing", () => {
      page(form(`onclick="return false"`));
      $("form").addEventListener("reset", (e) => e.preventDefault());
      type($("input"), "kept");
      $<HTMLFormElement>("form").reset();
      wait(1000);
      expect(data()).toEqual([{ q: "kept" }]);
    });

    it("after an answer: a text that waits still goes out, and nothing more", () => {
      page(`<form name="post"><input name="q" lvt-on:input="draft" lvt-mod:debounce="100"><button>x</button></form>`, waits);
      type($("input"), "one");
      wait(100);
      click($("button"));
      type($("input"), "two");
      events.end(sent[1].id, { success: true, errors: {} });
      expect($("input").value).toBe("");
      wait(1000);
      expect(sent.map((act) => [act.action, act.data.q])).toEqual([["draft", "one"], ["post", "one"], ["draft", "two"]]);
    });
  });

  it("a click or a scroll that waits does not go early", () => {
    page(`<b lvt-on:click="late" lvt-mod:debounce="100"></b><p lvt-on:click="now"></p>`);
    click($("b"));
    click($("p"));
    expect(actions()).toEqual(["now"]);
    wait(100);
    expect(actions()).toEqual(["now", "late"]);
  });

  it("two fields under one element have one each", () => {
    page(`<p lvt-on:input="set" lvt-mod:debounce="100"><input name="a"><input name="b"></p>`);
    type($("[name=a]"), "1");
    type($("[name=a]"), "2");
    type($("[name=b]"), "3");
    wait(100);
    expect(data()).toEqual([{ a: "2" }, { b: "3" }]);
  });

  it("of a private field that an update removes: the sign of a value", () => {
    page(`<input name="ssn" data-lvt-redact lvt-on:input="set" lvt-mod:debounce="100">`);
    type($("input"), "SECRET");
    $("input").remove();
    wait(100);
    expect(data()).toEqual([{ ssn: { redacted: true, field: "ssn" } }]);
  });

  it("do not go out after the end of the signal, also with flush", () => {
    page(editor);
    type(body(), "a");
    end.abort();
    events.flush();
    wait(1000);
    window.dispatchEvent(new Event("pagehide"));
    type(body(), "b");
    expect(sent).toEqual([]);
  });

  it("go away when the field shows a value of the server", () => {
    page(editor);
    type(body(), "a");
    events.forget(body());
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("Enter in a field with lvt-on:change sends the form with the text, and nothing more", () => {
    page(`<form name="save"><input name="a" lvt-on:change="rename"><button>x</button></form>`);
    type($("input"), "new");
    press($("input"), "Enter");
    wait(100);
    expect(sent).toMatchObject([{ action: "save", data: { a: "new" } }]);
    type($("input"), "newer");
    leave();
    expect(actions()).toEqual(["save", "rename"]);
  });

  it("if Enter then sends no form, the change goes out", () => {
    answer(false);
    page(`<form name="save" data-confirm="?"><input name="a" lvt-on:change="rename"><button>x</button></form>`);
    type($("input"), "new");
    press($("input"), "Enter");
    wait(0);
    expect(sent).toMatchObject([{ action: "rename", data: { a: "new" } }]);
  });

  it("the page hears when a save starts to wait and when none waits any more", () => {
    const heard: boolean[] = [];
    page(`${editor}<b lvt-on:click="late" lvt-mod:debounce="100"></b>`, { holding: (on) => heard.push(on) });
    click($("b"));
    type(body(), "a");
    type(body(), "ab");
    expect(heard).toEqual([true]);
    wait(150);
    expect(heard).toEqual([true, false]);
  });

  it("a lost save names its field, so the page can say what is not saved", () => {
    page(`<input name="a">`, withChange);
    type($("input"), "text");
    events.flush();
    expect(sent).toMatchObject([{ action: "change", event: "input", automatic: true, element: $("input"), field: $("input"), data: { a: "text" } }]);
  });

  it("stay if the submit that has their text waits, and the user then answers No", () => {
    page(`<form name="save" data-confirm="?" lvt-mod:debounce="100">${editor}<button>x</button></form>`);
    type(body(), "all");
    click($("button"));
    answer(false);
    click($("button"));
    wait(1000);
    expect(data()).toEqual([{ body: "all", id: "1" }]);
  });

  it("go out if the submit that has their text fails", () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    page(`<form name="save">${editor}</form>`, {
      send: (act) => {
        if (act.action === "save") throw new Error("no");
        sent.push(act);
      },
    });
    type(body(), "all");
    $<HTMLFormElement>("form").requestSubmit();
    expect(data()).toEqual([{ body: "all", id: "1" }]);
  });

  it("an error in send does not stop the acts behind it", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    page(`${editor}<form name="next"><button>x</button></form>`, {
      send: (act) => {
        sent.push(act);
        throw new Error("no");
      },
    });
    type(body(), "a");
    click($("button"));
    expect([actions(), posted]).toEqual([["draft", "next"], []]);
    expect(error).toHaveBeenCalledTimes(2);
  });
});

describe("lvt-mod:debounce and lvt-mod:throttle", () => {
  it("a form with lvt-on:input sends only the last text of a field, and a different field for itself", () => {
    page(`<form lvt-on:input="filter" lvt-mod:debounce="80" data-q="x"><input name="q"><input name="tag"><input name="only" type="checkbox"></form>`);
    for (const text of ["a", "ab", "abc"]) {
      type($("[name=q]"), text);
      wait(20);
    }
    expect(actions()).toEqual([]);
    wait(80);
    expect(sent.map((act) => act.data)).toEqual([{ q: "abc", tag: "", only: false }]);
    type($("[name=q]"), "abcd");
    type($("[name=tag]"), "t");
    type($("[name=tag]"), "tt");
    wait(80);
    expect(sent.slice(1).map((act) => act.data)).toEqual([
      { q: "abcd", tag: "", only: false },
      { q: "abcd", tag: "tt", only: false },
    ]);
  });

  it("a throttled slider sends the first value and the last one", () => {
    page(`<input type="range" name="v" lvt-on:input="set" lvt-mod:throttle="100">`);
    for (const value of ["10", "50", "70", "90"]) {
      type($("input"), value);
      wait(30);
    }
    wait(1000);
    expect(data()).toEqual([{ v: "10" }, { v: "90" }]);
    type($("input"), "20");
    expect(data()[2]).toEqual({ v: "20" });
  });

  it.each([
    ["the window", `<i lvt-on:window:scroll="pos" lvt-mod:debounce="100"></i>`, () => window.dispatchEvent(new Event("scroll"))],
    ["a button", `<i></i><button name="pos" lvt-mod:debounce="100">x</button>`, () => click($("button"))],
  ])("five events on %s with a debounce: one action, with the data of the last one", (_name, html, act) => {
    page(html);
    for (let i = 0; i < 5; i++) {
      $("[lvt-mod\\:debounce]").setAttribute("data-n", `${i}`);
      act();
    }
    expect(sent).toEqual([]);
    wait(100);
    expect(data()).toEqual([{ n: "4" }]);
  });

  it("with both, the debounce wins", () => {
    page(`<input name="v" lvt-on:input="set" lvt-mod:throttle="100" lvt-mod:debounce="100">`);
    type($("input"), "a");
    expect(sent).toEqual([]);
  });

  it("the event search never waits, and it takes the place of the text that waits", () => {
    page(`<input type="search" name="q" lvt-on:input="find" lvt-on:search="find" lvt-mod:debounce="300">`);
    type($("input"), "");
    fire($("input"), new Event("search", { bubbles: true }));
    wait(1000);
    expect(sent).toMatchObject([{ event: "search", data: { q: "" } }]);
  });

  it("a throttle drops a second submit, also in the browser", () => {
    page(`<form name="f" lvt-mod:throttle="1000"><button>x</button></form>`);
    click($("button"));
    click($("button"));
    expect([actions(), posted]).toEqual([["f"], []]);
    wait(1000);
    click($("button"));
    expect(actions()).toEqual(["f", "f"]);
  });

  it("a submit that waits is not lost with the page", () => {
    page(`<form name="f" lvt-mod:debounce="500"><input name="a"><button>x</button></form>`);
    type($("input"), "text");
    click($("button"));
    expect([sent, posted]).toEqual([[], []]);
    window.dispatchEvent(new Event("pagehide"));
    expect(data()).toEqual([{ a: "text" }]);
  });
});

describe("Change()", () => {
  it.each([
    [`<input name="a">`, true],
    [`<textarea name="a"></textarea>`, true],
    [`<input name="a" autocomplete="section-x name">`, true],
    [`<input>`, false],
    [`<input name="a" type="password">`, false],
    [`<input name="a" autocomplete="section-x CC-Number">`, false],
    [`<input name="a" autocomplete="one-time-code">`, false],
    [`<input name="a" autocomplete="current-password">`, false],
    [`<input name="a" data-lvt-redact>`, false],
    [`<input name="a"><i><input type="hidden" name="a" data-lvt-redact="b"></i>`, false],
    [`<form lvt-form:no-intercept><input name="a"></form>`, false],
    [`<form method="get" action="/search"><input name="a"><button>x</button><input type="image" name="i"></form>`, false],
    [`<form id="f" method="get" action="/search"><input name="a"><button>x</button></form><button form="f" name="find">y</button>`, true],
    [`<form><input name="a"><button formaction="/search">x</button></form>`, false],
    [`<form><input name="a"><input type="image" formaction="/search"></form>`, false],
    [`<form><input name="a"><button formaction="/search">x</button><button>y</button></form>`, true],
    [`<form method="get" action="/search"><input name="a"></form>`, false],
    [`<form method="get"><input name="a"></form>`, true],
    [`<form method="get" action="?q=1"><input name="a"><button>x</button></form>`, true],
    [`<form method="post" action="/here/"><input name="a"></form>`, true],
    [`<form method="get" action="/search"><input name="a"><button name="find">x</button></form>`, true],
  ])("%s", (html, goes) => {
    page(html, withChange);
    type($("input:not([type=hidden]), textarea"), "x");
    wait(299);
    expect(sent).toEqual([]);
    wait(1);
    expect(sent.map((act) => [act.action, act.data])).toEqual(goes ? [["change", { a: "x" }]] : []);
  });

  it.each<[string, () => void]>([
    ["at the start", () => page(`<input name="pw" type="password">`, withChange)],
    ["in an update", () => {
      page(`<p></p>`, withChange);
      $("p").innerHTML = `<input name="pw" type="password">`;
      events.scan($("p"));
    }],
    ["from a script", () => {
      page(`<p></p>`, withChange);
      $("p").innerHTML = `<input name="pw" type="password">`;
      type($("input"), "se");
    }],
    ["and a second field for the text", () => page(`<input name="pw" type="password"><input id="b" name="pw">`, withChange)],
  ])("a password does not go, also if the page shows it as text: %s", (_name, start) => {
    start();
    $("input").type = "text";
    type($("#b") ?? $("input"), "s");
    wait(1000);
    $("input").type = "password";
    type($("input"), "secr");
    $("input").type = "text";
    type($("#b") ?? $("input"), "secret1");
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("a field with its own lvt-on:input sends one action, and lvt-mod:debounce sets the pause", () => {
    page(`<input name="a" lvt-on:input="set"><input id="b" name="b" lvt-mod:debounce="1000">`, withChange);
    type($("[name=a]"), "x");
    type($("#b"), "y");
    wait(999);
    expect(actions()).toEqual(["set"]);
    wait(1);
    expect(actions()).toEqual(["set", "change"]);
  });

  it("a choice goes at once, and a list of checkboxes goes in full", () => {
    page(
      `<input type="checkbox" name="tags" value="a" checked><input type="checkbox" name="tags" value="b"><input type="radio" name="r" value="1"><select name="s" multiple><option>x<option>y</select>`,
      withChange
    );
    click($("[value=b]"));
    click($("[type=radio]"));
    choose($("select"), "x", "y");
    expect(data()).toEqual([{ tags: ["a", "b"] }, { r: "1" }, { s: ["x", "y"] }]);
    expect(sent.every((act) => act.automatic)).toBe(true);
  });

  describe("with an action of an element around the field: both go", () => {
    it("lvt-on:input for each text, and Change() after its pause", () => {
      page(`<main lvt-on:input="active"><input name="title"></main>`, withChange);
      type($("input"), "a");
      wait(200);
      type($("input"), "ab");
      wait(300);
      expect(sent.map((act) => [act.action, act.data.title])).toEqual([["active", "a"], ["active", "ab"], ["change", "ab"]]);
    });

    it("a form with lvt-on:input and a throttle", () => {
      page(`<form name="f" lvt-on:input="dirty" lvt-mod:throttle="5000"><input name="title"></form>`, withChange);
      type($("input"), "a");
      type($("input"), "ab");
      wait(300);
      expect(actions()).toEqual(["dirty", "change"]);
    });

    it("lvt-on:change around a text field, and the user leaves it at once", () => {
      page(`<form name="f" lvt-on:change="dirty"><input name="title"></form>`, withChange);
      type($("input"), "ab");
      leave();
      expect(actions()).toEqual(["dirty"]);
      wait(300);
      expect(actions()).toEqual(["dirty", "change"]);
    });

    it("a select, and a checkbox with both events", () => {
      page(`<main lvt-on:input="seen" lvt-on:change="dirty"><select name="k"><option>1<option>2</select><input type="checkbox" name="c"></main>`, withChange);
      choose($("select"), "2");
      expect(sent.map((act) => [act.action, act.data])).toEqual(["seen", "dirty", "change"].map((name) => [name, { k: "2" }]));
      sent = [];
      click($("input"));
      expect(actions()).toEqual(["seen", "dirty", "change"]);
    });

    it("a checkbox whose click has an action: only this one", () => {
      page(`<main lvt-on:change="dirty"><input type="checkbox" name="c" lvt-on:click="toggle"></main>`, withChange);
      click($("input"));
      expect(actions()).toEqual(["toggle"]);
    });

    it("the text of a submit is not sent again, and after a reset both get the value of now", () => {
      page(`<form name="f" lvt-on:input="dirty"><input name="title" value="x"><button>x</button></form>`, withChange);
      type($("input"), "ab");
      click($("button"));
      wait(300);
      expect(actions()).toEqual(["dirty", "f"]);
      sent = [];
      type($("input"), "abc");
      wait(300);
      sent = [];
      $<HTMLFormElement>("form").reset();
      wait(0);
      expect(sent.map((act) => [act.action, act.data])).toEqual([["dirty", { title: "x" }], ["change", { title: "x" }]]);
    });
  });

  it("a data-* of the field does not replace its text", () => {
    page(`<input name="title" data-title="old">`, withChange);
    type($("input"), "new");
    wait(300);
    expect(data()).toEqual([{ title: "new" }]);
  });

  it("a part of a date goes away: the server gets the empty text", () => {
    page(`<input type="date" name="d" value="2026-01-02">`, withChange);
    Object.defineProperty($("input"), "validity", { value: { badInput: true } }); // jsdom has no parts of a date
    type($("input"), "");
    wait(300);
    expect(data()).toEqual([{ d: "" }]);
  });

  it("starts when the controller is known to have it", () => {
    let has = false;
    page(`<input name="a">`, { hasChange: () => has });
    type($("input"), "x");
    has = true;
    type($("input"), "xy");
    wait(300);
    expect(data()).toEqual([{ a: "xy" }]);
  });
});

describe("the values", () => {
  it("a button sends three texts, and data-* of the client stays", () => {
    page(`<button name="go" value="61977923" data-n="Infinity" data-ok="true" data-zip="90210" data-key="k" data-confirm="?" data-lvt-target="#x">x</button>`);
    click($("button"));
    expect(data()).toEqual([{ value: "61977923", n: "Infinity", ok: "true", zip: "90210" }]);
    expect(sent[0].submitter).toBeUndefined();
  });

  it.each([
    [`<input type="checkbox" name="c">`, true, false],
    [`<input type="checkbox" name="c" value="7">`, "7", false],
    [`<input type="checkbox" name="c" value="7"><input type="checkbox" name="c" value="8" checked>`, ["7", "8"], ["8"]],
  ])("%s in a form and with lvt-on:change", (html, ticked, unticked) => {
    page(`<form name="f" lvt-on:change="set">${html}</form><p lvt-on:change="one">${html}</p>`);
    for (const el of [$("form input"), $("p input")]) {
      click(el);
      click(el);
    }
    expect(data()).toEqual([ticked, unticked, ticked, unticked].map((c) => ({ c })));
  });

  it("disabled fields are not in the data, as in HTML", () => {
    page(`<form name="f" lvt-on:change="set">
      <input type="checkbox" name="ids" value="1" checked disabled><input type="checkbox" name="ids" value="2" checked>
      <input type="checkbox" name="lock" checked disabled><select name="d" multiple disabled><option selected>1</select>
      <fieldset disabled><input type="checkbox" name="c" value="9" checked><select name="s" multiple><option selected>1</select><input name="t" value="1"></fieldset>
      <button>x</button></form>`);
    click($("button"));
    expect(data()).toEqual([{ ids: ["2"] }]);
    expect(Object.keys(data()[0])).toEqual(Array.from(new FormData($("form") as any).keys()));
    click($("[value='2']"));
    expect(data()[1]).toEqual({ ids: [] });
  });

  it("the key is the one of the row: of the field, of the clicked button, or of the element", () => {
    page(`<form name="f"><p data-key="1"><button>x</button></p><p data-key="2"><button id="b">x</button></p></form>
      <p data-key="3" lvt-on:change="set"><i data-key="4"><input id="t"></i></p><p data-key="5"><b lvt-on:click="go"></b></p><u lvt-on:click="go"></u>`);
    click($("#b"));
    type($("#t"), "x");
    leave();
    click($("b"));
    click($("u"));
    expect(sent.map((act) => act.key)).toEqual(["2", "4", "5", null]);
  });

  it("two submits that wait, from buttons in two rows, both go", () => {
    page(`<form name="f" lvt-mod:debounce="100"><p data-key="1"><button>x</button></p><p data-key="2"><button>x</button></p></form>`);
    click($("[data-key='1'] button"));
    click($("[data-key='1'] button"));
    click($("[data-key='2'] button"));
    wait(100);
    expect(sent.map((act) => act.key)).toEqual(["1", "2"]);
  });

  it("a checkbox without a name", () => {
    page(`<input type="checkbox" lvt-on:change="set">`);
    click($("input"));
    click($("input"));
    expect(data()).toEqual([{ value: true }, { value: false }]);
  });

  it("a checkbox without a value in each row of one form stands for itself", () => {
    page(`<form><input type="checkbox" name="done" data-id="1" lvt-on:change="toggle"><input type="checkbox" name="done" data-id="2" lvt-on:change="toggle"></form>`);
    click($("[data-id='2']"));
    expect(data()).toEqual([{ id: "2", done: true }]);
  });

  it("a form: lists, a hidden field of a checkbox, no files, and a field with the name of the button", () => {
    page(`<form name="f">
      <input name="t" value="007"><input name="n" value="1"><input name="n" value="2">
      <input type="hidden" name="c" value="0"><input type="checkbox" name="c">
      <select name="s" multiple><option selected>x</select><select name="e" multiple><option>x</select>
      <input type="radio" name="r" value="1"><input type="radio" name="r" value="2" checked>
      <input type="file" name="file"><input name="save" value="kept"><input name="__proto__" value="p">
      <button name="save" value="9" data-id="3">x</button></form>`);
    click($("button"));
    const { data: got, submitter } = sent[0];
    expect(Object.entries(got).sort()).toEqual(
      Object.entries({ t: "007", n: ["1", "2"], c: false, s: ["x"], e: [], r: "2", save: "kept", value: "9", id: "3" })
        .concat([["__proto__", "p"]] as any)
        .sort()
    );
    expect(submitter).toBe($("button"));
  });

  it("the button wins over the field, and the field over data-* of the form", () => {
    page(`<form name="f" data-id="form" data-a="1"><input name="id" value="field"><button id="x">x</button><button id="y" data-id="button">y</button></form>`);
    click($("#x"));
    click($("#y"));
    expect(data()).toEqual([{ id: "field", a: "1" }, { id: "button", a: "1" }]);
  });

  it("the entries of the multi-select dropdown of lvt say which one the user clicked", () => {
    page(`<div role="listbox">${["apple", "pear"].map((name) => `
      <label role="option" class="flex"><input type="checkbox" lvt-on:change="toggle_item_x" data-value="${name}" class="sr"><span>${name}</span></label>`).join("")}</div>`);
    click($("label"));
    click($("label"));
    click($("[data-value=pear]"));
    expect(sent.map((act) => [act.action, act.data])).toEqual(["apple", "apple", "pear"].map((value) => ["toggle_item_x", { value }]));
  });

  it.each([
    [`<input type="radio" data-value="gold" lvt-on:change="set">`, { value: "gold" }],
    [`<input value="typed" data-value="17" lvt-on:change="set">`, { value: "17" }],
    [`<select data-value="7" lvt-on:change="set"><option>1</select>`, { value: "7" }],
    [`<input type="checkbox" name="id" data-id="5" lvt-on:change="set">`, { id: "5" }],
    [`<p data-s="row" lvt-on:change="set"><select name="s"><option>1</select></p>`, { s: "row" }],
    [`<form data-s="row" name="f" lvt-on:change="set"><select name="s"><option>1</select></form>`, { s: "1" }],
    [`<input name="key" value="typed" data-key="5" lvt-on:change="set">`, { key: "typed" }],
  ])("the data-* of the element wins over its field, but not that of a form: %s", (html, expected) => {
    page(html);
    fire($("input, select"), new Event("change", { bubbles: true }));
    expect(data()).toEqual([expected]);
  });

  it.each(["data-value", "value"])("a debounced change goes for each entry that the element shows in its %s", (name) => {
    page(`<input type="checkbox" ${name}="apple" lvt-on:change="toggle" lvt-mod:debounce="100">`);
    click($("input"));
    $("input").setAttribute(name, "pear");
    click($("input"));
    wait(100);
    expect(data()).toEqual([{ value: "apple" }, { value: "pear" }]);
  });

  it.each(["change", "input"])("a checkbox with a value and its own lvt-on:%s says which one the user clicked, also in a form", (event) => {
    const box = (id: number) => `<input type="checkbox" name="id" value="${id}" lvt-on:${event}="toggle">`;
    page(`<form name="f">${box(11)}${box(12)}<button>x</button></form>`);
    for (const id of [11, 12, 11]) click($(`[value="${id}"]`));
    click($("button"));
    expect(data()).toEqual([{ id: "11" }, { id: "12" }, { id: "11" }, { id: ["12"] }]);
  });

  it("the label of an <input type=submit> does not replace a field named value", () => {
    page(`<form name="f"><input name="value" value="text"><input type="submit" value="Save"></form>`);
    click($("[type=submit]"));
    expect(data()).toEqual([{ value: "text" }]);
  });

  it("lvt-on:change around a select has its name and value, and no other private field", () => {
    page(`<p lvt-on:change="set" data-id="1"><select name="s"><option>a<option>b</select><input name="ssn" data-lvt-redact value="SECRET"></p>`);
    choose($("select"), "b");
    expect(data()).toEqual([{ id: "1", s: "b" }]);
  });

  it("two selected entries with lvt-on:change", () => {
    page(`<select name="s" multiple lvt-on:change="set"><option>a<option>b<option>c</select>`);
    choose($("select"), "a", "b");
    expect(sent).toMatchObject([{ data: { s: ["a", "b"] }, automatic: false }]);
  });

  it("other keys than Enter send no text", () => {
    page(`<input name="a" value="x" lvt-on:keydown="down" lvt-key="ArrowDown" data-id="1">`);
    press($("input"), "ArrowDown");
    expect(data()).toEqual([{ id: "1" }]);
  });

  it("only an input event and Change() are automatic", () => {
    page(`<select name="a" lvt-on:change="a"><option>1<option>2</select><input name="b" lvt-on:input="b"><button name="c">x</button>`);
    choose($("select"), "2");
    type($("[name=b]"), "x");
    click($("button"));
    expect(sent.map((act) => act.automatic)).toEqual([false, true, false]);
  });

  it("lvt-on:submit has the rules of each other submit", () => {
    page(`<form lvt-on:submit="save"><button name="b" value="7" data-x="9">x</button></form><form id="n" lvt-on:submit="no" lvt-form:no-intercept><button>y</button></form>`);
    click($("button"));
    click($("#n button"));
    expect(sent).toMatchObject([{ action: "save", data: { value: "7", x: "9" }, submitter: $("button") }]);
    expect(posted).toEqual(["n"]);
  });
});

describe("listeners", () => {
  it.each(["dblclick", "paste", "pointerdown", "focusin", "my-event"])("lvt-on:%s", (name) => {
    page(`<p lvt-on:${name}="go" data-id="1"><b>x</b></p>`);
    fire($("b"), new Event(name, { bubbles: true }));
    expect(sent).toMatchObject([{ action: "go", event: name, data: { id: "1" } }]);
  });

  it.each(["focus", "blur", "mouseenter", "mouseleave", "toggle"])("lvt-on:%s, which does not bubble, asks only its target", (name) => {
    page(`<p lvt-on:${name}="outer"><b lvt-on:${name}="go">x</b><i>y</i></p>`);
    fire($("b"), new Event(name));
    fire($("i"), new Event(name));
    expect(actions()).toEqual(["go"]);
  });

  it("scan finds a new event in an update, one time", () => {
    page(`<ul></ul>`);
    $("ul").innerHTML = `<li lvt-on:dblclick="edit">x</li>`;
    events.scan($("ul"));
    events.scan($("li"));
    fire($("li"), new MouseEvent("dblclick", { bubbles: true }));
    expect(actions()).toEqual(["edit"]);
  });

  describe("an empty lvt-on: stops the event for the elements around it, and sends nothing", () => {
    it("a click on the content of a modal", () => {
      page(`<div id="far" lvt-on:click="close"><div lvt-on:click=""><b>panel</b><button name="save">x</button><form name="f"><button id="s">x</button></form></div></div>`);
      click($("b"));
      expect(actions()).toEqual([]);
      click($("button"));
      click($("#s"));
      click($("#far"));
      expect(actions()).toEqual(["save", "f", "close"]);
    });

    it("a button with a name, and one that sends a form", () => {
      page(`<p lvt-on:click="open"><button name="a" lvt-on:click="">x</button><form name="f"><button id="s" lvt-on:click="">x</button></form></p>`);
      click($("button"));
      click($("#s"));
      expect(actions()).toEqual(["a", "f"]);
    });

    it("a label and its checkbox", () => {
      page(`<p lvt-on:click="open"><label lvt-on:click="">x<input type="checkbox" lvt-on:change="toggle"></label></p>`);
      click($("label"));
      expect(actions()).toEqual(["toggle"]);
    });

    it("a change, and the click that made it then goes to the row", () => {
      page(`<p lvt-on:click="open" lvt-on:change="set"><i lvt-on:change=""><input type="checkbox" name="a"></i></p>`);
      click($("input"));
      expect(actions()).toEqual(["open"]);
    });

    it("a field that saves itself still does it", () => {
      page(`<p lvt-on:input="far"><input name="a" lvt-on:input=""></p>`, withChange);
      type($("input"), "x");
      wait(300);
      expect(actions()).toEqual(["change"]);
    });

    it("a key that fits, and no other key", () => {
      page(`<p lvt-on:keydown="close" lvt-key="Escape"><input id="all" lvt-on:keydown=""><input id="one" lvt-on:keydown="" lvt-key="Enter"></p>`);
      press($("#all"), "Escape");
      expect(actions()).toEqual([]);
      press($("#one"), "Escape");
      expect(actions()).toEqual(["close"]);
    });

    it("the click of a key: the action for the key still runs", () => {
      page(`<p lvt-on:keydown="open" lvt-key="Enter"><button type="button" lvt-on:click="">x</button></p>`);
      press($("button"), "Enter");
      expect(actions()).toEqual(["open"]);
    });
  });

  const cancel = (e: Event) => e.preventDefault();
  it.each([
    ["on the document, added later", () => document, false],
    ["on the body, added later", () => document.body, false],
    ["on the window in the capture phase", () => window, true],
  ])("a script of the page can cancel a click and a submit: %s", (_name, target, capture) => {
    page(`<button name="a">x</button><form name="f"><button id="s">x</button></form><p lvt-on:keydown="key"><input></p>`);
    for (const type of ["click", "submit", "keydown"]) target().addEventListener(type, cancel, { capture, signal: end.signal });
    click($("button"));
    $<HTMLFormElement>("form").requestSubmit();
    press($("input"), "a");
    expect(actions()).toEqual(["key"]);
  });

  it("onclick=\"return confirm()\" cancels it too", () => {
    answer(false);
    page(`<button name="a" onclick="return confirm('?')">x</button><form name="f" onsubmit="return confirm('?')"><button>y</button></form>`);
    click($("button"));
    click($("form button"));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect([sent, posted]).toEqual([[], []]);
  });

  it("no listener is left after the end of the signal", () => {
    const added = [document, window].map((target) => jest.spyOn(target, "addEventListener"));
    const removed = [document, window].map((target) => jest.spyOn(target, "removeEventListener"));
    page(`<p lvt-on:focus="a" lvt-on:window:scroll="b"></p>`);
    end.abort();
    const left = added.flatMap((spy, i) =>
      spy.mock.calls.filter(([, listener, options]) => {
        const { signal } = (typeof options === "object" ? options : {}) as AddEventListenerOptions;
        return !signal?.aborted && !removed[i].mock.calls.some((call) => call[1] === listener);
      })
    );
    expect(left).toEqual([]);
  });

  it("does nothing if the signal ended before", () => {
    end.abort();
    page(`<button name="a">x</button>`);
    click($("button"));
    expect(sent).toEqual([]);
  });
});

describe("more than one root", () => {
  const roots = (html: string) => {
    document.body.innerHTML = html;
    const got: string[] = [];
    const ends = ["a", "b"].map((id) => {
      const control = new AbortController();
      end.signal.addEventListener("abort", () => control.abort());
      attachEvents($(`#${id}`), { send: (act) => void got.push(`${id}:${act.action}`), signal: control.signal });
      return control;
    });
    return { got, ends };
  };

  it("in each other: the nearest one takes the event, also for the window", () => {
    const { got, ends } = roots(`<div id="a" lvt-on:click="row"><i lvt-on:window:resize="size"></i><div id="b"><button name="x">x</button><b>y</b><i lvt-on:window:resize="size"></i></div></div>`);
    click($("button"));
    click($("b"));
    click($("#a"));
    window.dispatchEvent(new Event("resize"));
    expect(got).toEqual(["b:x", "a:row", "a:size", "b:size"]);
    ends[1].abort();
    click($("b"));
    expect(got.slice(4)).toEqual(["a:row"]);
  });

  it("side by side: the end of one does not end the other", () => {
    const { got, ends } = roots(`<div id="a"><button name="x">x</button></div><div id="b"><button name="y">y</button></div>`);
    ends[0].abort();
    click($("[name=x]"));
    click($("[name=y]"));
    expect(got).toEqual(["b:y"]);
  });

  it("a second call for one root takes the place of the first", () => {
    page(`<button name="x">x</button>`);
    page(`<button name="x">x</button>`);
    click($("button"));
    expect(actions()).toEqual(["x"]);
  });
});

describe("two copies of this code on one page", () => {
  const copy = (): typeof attachEvents => {
    let load!: typeof attachEvents;
    jest.isolateModules(() => (load = require("../events/attach").attachEvents));
    return load;
  };

  it("the nearest root takes the event, and an element takes a key from the window", () => {
    document.body.innerHTML = `<div id="a" lvt-on:click="row"><i lvt-on:window:keydown="close" lvt-key="Escape"></i><div id="b"><button name="del">x</button><input lvt-on:keydown="clear" lvt-key="Escape"></div></div>`;
    const got: string[] = [];
    const ids = new Set<number>();
    for (const id of ["a", "b"]) {
      copy()($(`#${id}`), { send: (act) => (got.push(`${id}:${act.action}`), void ids.add(act.id)), signal: end.signal });
    }
    click($("button"));
    press($("input"), "Escape");
    expect(got).toEqual(["b:del", "b:clear"]);
    expect(ids.size).toBe(2);
  });
});

describe("send without a connection, as a block in a page", () => {
  describe("false does not lose a text", () => {
    /** Refuses each act that is no automatic save. */
    const refuses: Partial<Page> = { hasChange: () => true, send: (act) => (sent.push(act), act.automatic ? undefined : false) };
    let again: jest.SpyInstance;
    let error: jest.SpyInstance;
    beforeEach(() => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      error = jest.spyOn(console, "error").mockImplementation(() => {});
      again = jest.spyOn(HTMLFormElement.prototype, "requestSubmit");
    });
    const sendsText = () => sent.some((act) => act.automatic && act.data.note === "text");

    it.each([
      ["of an Enter", `<input name="note" lvt-on:keydown="add" lvt-key="Enter">`, () => press($("input"), "Enter")],
      ["with a private field", `<form><input name="note"><input name="ssn" data-lvt-redact><button>x</button></form>`, () => click($("button"))],
      ["with method=dialog", `<form method="dialog"><input name="note"><button>x</button></form>`, () => click($("button"))],
    ])("%s", (_name, html, act) => {
      page(html, refuses);
      type($("input"), "text");
      act();
      expect(sendsText()).toBe(true);
    });

    const late = `<form method="post" lvt-mod:debounce="100"><input name="note"><input type="hidden" name="id" value="1"><button name="save">x</button></form>`;

    it("of a form that waited: the browser gets it with its button, and the page does not see it again", () => {
      page(late, refuses);
      type($("input"), "text");
      const seen = jest.fn();
      click($("button"));
      $("form").addEventListener("submit", seen);
      wait(100);
      expect([again.mock.contexts, again.mock.calls]).toEqual([[$("form")], [[$("button")]]]);
      expect([seen.mock.calls.length, sendsText(), actions()]).toEqual([0, false, ["save"]]);
      $<HTMLFormElement>("form").requestSubmit();
      expect(seen).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["shows a different record", () => ($("[name=id]").value = "2")],
      ["is in a row with a different record", () => root.setAttribute("data-key", "2")],
      ["is gone", () => $("form").remove()],
      ["lost its button", () => $("button").remove()],
      ["is not valid now", () => $("input").setCustomValidity("no"), 1],
    ])("of a form that waited and %s: the text goes out alone, and the console names the form", (_name, change, tries = 0) => {
      page(late, refuses);
      type($("input"), "text");
      click($("button"));
      change();
      wait(1000);
      expect(again).toHaveBeenCalledTimes(tries);
      expect(error).toHaveBeenCalledTimes(1);
      expect(sendsText()).toBe(true);
    });
  });

  it("false leaves the form to the browser, and nothing drops a second click while the block is busy", () => {
    let busy = false;
    page(`<form id="f"><input name="a"><button>x</button></form><form name="add"><button id="b">y</button></form>`, {
      send: (act) => {
        if (act.event === "submit" && act.action === "submit") return false;
        if (busy) return;
        busy = true;
        sent.push(act);
      },
    });
    click($("button"));
    expect([sent, posted]).toEqual([[], ["f"]]);
    click($("#b"));
    click($("#b"));
    expect([actions(), posted]).toEqual([["add"], ["f"]]);
  });

  it("false never gives a private value to the browser", () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    page(`<form><input name="ssn" data-lvt-redact value="SECRET"><button>x</button></form>`, { send: () => false });
    click($("button"));
    expect(posted).toEqual([]);
  });
});

describe("drag", () => {
  const drag = (el: Element, name: string, more: object = {}) => {
    const store = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => store.set(k, v), getData: (k: string) => store.get(k) ?? "", ...more };
    return fire(el, Object.assign(new Event(name, { bubbles: true, cancelable: true }), { dataTransfer, ...more }));
  };

  it("an empty value only prepares the drop, also with a throttle", () => {
    page(`<li data-key="k" lvt-on:dragover="" lvt-on:drop="move" lvt-mod:throttle="1000"><b>x</b></li>`);
    expect(drag($("b"), "dragover").defaultPrevented).toBe(true);
    const drop = drag($("b"), "drop", { getData: () => "from" });
    expect(drop.defaultPrevented).toBe(true);
    expect(sent).toMatchObject([{ action: "move", data: { dragSourceKey: "from", dragTargetKey: "k" } }]);
  });

  it("the pointer between two parts of one element sends nothing", () => {
    page(`<li lvt-on:dragenter="in"><b>x</b></li>`);
    drag($("li"), "dragenter", { relatedTarget: $("b") });
    drag($("li"), "dragenter", { relatedTarget: root });
    expect(actions()).toEqual(["in"]);
  });
});

/**
 * A block of tinkerdown has only `send`. These are the 38 cases in which its own event code and that
 * of the client were compared, with the values after the move to this code.
 */
describe("a block without a client", () => {
  const button = (html: string) => `<button name="Del" ${html}>x</button>`;
  const form = (html: string, name = "Add") => `<form name="${name}">${html}<button>x</button></form>`;
  const press1 = () => click($("button"));
  const change = () => fire($("input, select"), new Event("change", { bubbles: true }));
  const typed = (...texts: string[]) => () => texts.forEach((text) => type($("input"), text));
  const input = (html: string) => `<input name="n" lvt-on:input="F" ${html}>`;

  it.each<[string, string, () => void, [string, object][], object?]>([
    ["data-user-id", button(`data-user-id="7"`), press1, [["Del", { "user-id": "7" }]]],
    ["data-id number", button(`data-id="7"`), press1, [["Del", { id: "7" }]]],
    ["data-id 007 / 1e3 / true", button(`data-a="007" data-b="1e3" data-c="true"`), press1, [["Del", { a: "007", b: "1e3", c: "true" }]]],
    ["data-key", button(`data-key="k1"`), press1, [["Del", {}]]],
    ["button value", button(`value="5"`), press1, [["Del", { value: "5" }]]],
    ["data-confirm refused", button(`data-confirm="Sure?"`), press1, [], { asked: 1 }],
    ["data-confirm on lvt-on:click", `<a lvt-on:click="Del" data-confirm="Sure?">x</a>`, () => click($("a")), [], { asked: 1 }],
    ["data-confirm on submit button", `<form name="F">${button(`data-confirm="Sure?"`)}</form>`, press1, [], { asked: 1 }],
    ["named button with lvt-on:click", `<button name="A" lvt-on:click="B">x</button>`, press1, [["B", {}]]],
    ["lvt-on:click inside named button", `<button name="A"><i lvt-on:click="B">x</i></button>`, () => click($("i")), [["B", {}]]],
    ["button without name in a row", `<div lvt-on:click="Row"><button>x</button></div>`, press1, [["Row", {}]]],
    ["named reset button", `<button name="A" type="reset">x</button>`, press1, []],
    ["named button with commandfor", `<button name="A" commandfor="d" command="show-modal">x</button><dialog id="d"></dialog>`, press1, []],
    ["child of row", `<p lvt-on:click="Row" data-id="a"><span>x</span></p>`, () => click($("span")), [["Row", { id: "a" }]]],
    ["click default (checkbox)", `<input type="checkbox" lvt-on:click="Toggle" data-id="a">`, () => click($("input")), [["Toggle", { id: "a" }]]],
    ["form no name, button no name", `<form><input name="t" value="v"><button>x</button></form>`, press1, [["submit", { t: "v" }]]],
    ["form name", form(`<input name="t" value="v">`), press1, [["Add", { t: "v" }]]],
    ["submitter name + value + data", `<form name="F"><input name="t" value="v"><button name="Add" value="9" data-id="3">x</button></form>`, press1, [["Add", { t: "v", value: "9", id: "3" }]]],
    ["lvt-form:action, which goes in M5e", `<form name="F" lvt-form:action="Z"><button name="Add">x</button></form>`, press1, [["Add", {}]]],
    ["lvt-on:submit", `<form name="F" lvt-on:submit="Z"><button>x</button></form>`, press1, [["Z", {}]]],
    ["lvt-form:no-intercept", `<form name="F" lvt-form:no-intercept><button>x</button></form>`, press1, [], { posted: ["form"] }],
    ["form number text", form(`<input name="t" value="7">`), press1, [["Add", { t: "7" }]]],
    ["checkbox ticked", form(`<input type="checkbox" name="c" checked>`), press1, [["Add", { c: true }]]],
    ["checkbox not ticked", form(`<input type="checkbox" name="c">`), press1, [["Add", { c: false }]]],
    ["checkbox group", form(`<input type="checkbox" name="c" value="a" checked><input type="checkbox" name="c" value="b" checked>`), press1, [["Add", { c: ["a", "b"] }]]],
    ["change select", `<select name="f.level" lvt-on:change="Filter"><option>warn</option></select>`, change, [["Filter", { "f.level": "warn" }]]],
    ["change field no name", `<input value="7" lvt-on:change="F">`, change, [["F", { value: "7" }]]],
    ["change field with data-*", `<input name="n" value="v" data-id="3" lvt-on:change="F">`, change, [["F", { n: "v", id: "3" }]]],
    ["change on parent", `<div lvt-on:change="F" data-id="3"><input name="n" value="v"></div>`, change, [["F", { n: "v", id: "3" }]]],
    ["change checkbox", `<input type="checkbox" name="n" lvt-on:change="F">`, change, [["F", { n: false }]]],
    ["debounce last value", input(`lvt-mod:debounce="100"`), typed("a", "ab"), [["F", { n: "ab" }]]],
    ["throttle", input(`lvt-mod:throttle="100"`), typed("a", "ab", "abc"), [["F", { n: "a" }], ["F", { n: "abc" }]]],
    ["both throttle and debounce", input(`lvt-mod:throttle="100" lvt-mod:debounce="100"`), typed("a", "ab"), [["F", { n: "ab" }]]],
    ["debounce then destroy", input(`lvt-mod:debounce="100"`), () => (type($("input"), "a"), end.abort()), []],
    ["debounced lvt-on:click", `<b lvt-on:click="F" lvt-mod:debounce="100">x</b>`, () => (click($("b")), click($("b"))), [["F", {}]]],
    ["keydown", `<input name="n" lvt-on:keydown="K" lvt-key="Enter">`, () => press($("input"), "Enter"), [["K", { n: "" }]]],
    ["second click: only the busy rule of the block drops it", `<button name="Inc">x</button>`, () => (press1(), press1()), [["Inc", {}], ["Inc", {}]]],
    ["second submit: the same", form(`<input name="t" value="v">`), () => (press1(), press1()), [["Add", { t: "v" }], ["Add", { t: "v" }]]],
  ])("%s", (_name, html, act, expected, more = {}) => {
    answer(false);
    page(html);
    act();
    wait(1000);
    expect({ sent: sent.map((a) => [a.action, a.data]), posted, asked: confirm.mock.calls.length }).toEqual({
      sent: expected,
      posted: [],
      asked: 0,
      ...more,
    });
  });
});

/** Each rule of the plan, with a page and an act for which it decides. */
describe("the rules that the tool shows", () => {
  const row = `<li lvt-on:click="open">`;
  it.each<[string, string, () => void, Partial<Page>?]>([
    ["e1", `<form name="f"><input><button lvt-on:click="p">x</button></form>`, () => press($("input"), "Enter")],
    ["e2", row, () => click($("li"))],
    ["e3", `<button name="a">x</button>`, () => click($("button"))],
    ["e4", `<form></form>`, () => $<HTMLFormElement>("form").requestSubmit()],
    ["e5", `${row}<form><button>x</button></form>`, () => click($("button"))],
    ["e6", `${row}<label>a<input></label>`, () => click($("label"))],
    ["e7", `${row}<input type="checkbox" lvt-on:change="a">`, () => click($("input"))],
    ["e8", `<b>x</b>`, () => click($("b"))],
    ["g1", `<b lvt-on:click="a" onclick="return false">x</b>`, () => click($("b"))],
    ["g2", `<b lvt-on:dragover="">x</b>`, () => fire($("b"), new Event("dragover", { bubbles: true }))],
    ["g3", `<b tabindex="0" lvt-on:keydown="a" lvt-key="k">x</b>`, () => press($("b"), "k", composing)],
    ["g4", `<b lvt-on:click="a" lvt-mod:throttle="9">x</b>`, () => (click($("b")), click($("b")))],
    ["g5", `<b lvt-on:click="a" data-confirm="?">x</b>`, () => (answer(false), click($("b")))],
    ["g6", `<form lvt-form:no-intercept></form>`, () => $<HTMLFormElement>("form").requestSubmit()],
    ["g7", `<input lvt-on:input="a" lvt-mod:debounce="9">`, () => type($("input"), "x")],
    ["g8", `<b lvt-on:click="a">x</b>`, () => click($("b"))],
  ])("%s", (rule, html, act) => {
    page(html);
    act();
    expect(rules).toContain(rule);
  });

  it("g1 names the element that lost its action", () => {
    const lost: unknown[] = [];
    page(`<label lvt-on:click="a">x<input type="checkbox" lvt-on:click="b"></label>`, {
      decided: (rule, _e, element) => rule === "g1" && lost.push(element),
    });
    click($("label"));
    expect(actions()).toEqual(["a"]);
    expect(lost).toEqual([$("input")]);
  });
});
