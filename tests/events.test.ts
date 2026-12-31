import { isCancelled, listenLast } from "../dom/cancelled";
import { attachEvents, type Act, type Events, type Page } from "../events/attach";
import { submitButtons } from "../events/forms";
import { FormLifecycleManager } from "../state/form-lifecycle-manager";
import { choose, click, composing, fire, key, leave, press, type } from "./helpers/user";

let root: HTMLElement;
/** The fields that got a text of the server that the page never sent. */
let other: Set<Element>;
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
    isOther: (field) => other.has(field) || undefined,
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
  other = new Set();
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
    ["Change(), which the row does not see", `<input type="checkbox" name="done">`, withChange, ["open", "change"]],
    ["lvt-on:click and Change()", `<input type="checkbox" name="done" lvt-on:click="toggle">`, withChange, ["toggle", "change"]],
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
    ["data-confirm", `<form name="add" data-confirm="?">${add}<button>x</button></form>`, 0],
    ["the submit, from the page", `<form name="add" onsubmit="return confirm('?')">${add}<button>x</button></form>`, 1],
    ["the click, from the page", `<form name="add">${add}<button onclick="return confirm('?')">x</button></form>`, 1],
  ])("by No for %s of an Enter: its keyup sends nothing only if the client asked", (_name, html, count) => {
    answer(false);
    page(html);
    press($("input"), "Enter");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(count);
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

    it("a submit button whose form stays, because a field is missing: the element", () => {
      step("Enter", `<form name="save"><input required><button>x</button></form>`);
      press($("button"), "Enter");
      wait(0);
      expect(actions()).toEqual(["next"]);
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
      fire(box, new MouseEvent("click", { bubbles: true, detail: 0 }));
      wait(0);
      expect(actions()).toEqual(["tick"]);
    });

    it("the throttle of the button: a second Enter goes to the element, because the page hides the click", () => {
      step("Enter", `<button type="button" name="pay" lvt-mod:throttle="1000">x</button>`);
      press($("button"), "Enter");
      press($("button"), "Enter");
      wait(0);
      expect(actions()).toEqual(["pay", "next"]);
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
    const enter = () => (key($("input"), "keydown", { key: "Enter" }), fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true })), $<HTMLFormElement>("form").requestSubmit());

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
      wait(0);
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

  it("a change that is farther away than the click goes beside it", () => {
    page(`<main lvt-on:change="dirty"><p lvt-on:click="open"><input type="checkbox"></p></main>`);
    click($("input"));
    expect(actions()).toEqual(["open", "dirty"]);
  });

  it("a label whose word stops the click: the click on its field still opens the row", () => {
    page(`<p lvt-on:click="open"><label><b onclick="event.stopPropagation()">x</b><input type="checkbox"></label></p>`);
    click($("b"));
    expect(actions()).toEqual(["open"]);
  });

  it("Enter on the submit button of a form, in an element that names it: the button is nearer", () => {
    page(`<form name="save"><p lvt-on:keydown="next" lvt-key="Enter"><input name="a"><button>x</button></p></form>`);
    press($("button"), "Enter");
    expect(actions()).toEqual(["save"]);
    press($("input"), "Enter");
    expect(actions()).toEqual(["save", "next"]);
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
      wait(0);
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

  it.each([
    ["listens to all keys: only this one", "", ["look", "look"]],
    ["names a different key: the outer one gets Escape", `lvt-key="a"`, ["close", "look"]],
  ])("an element around a field names Escape, and the field %s", (_name, filter, expected) => {
    page(`<p lvt-on:keydown="close" lvt-key="Escape"><input lvt-on:keydown="look" ${filter}></p>`);
    press($("input"), "Escape");
    press($("input"), "a");
    expect(actions()).toEqual(expected);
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
    fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
    fire($("button"), new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect([actions(), rules]).toEqual([[], expect.arrayContaining(["e1"])]);
  });

  const picture = `<input type="image" alt="Save">`;
  it.each([
    ["a picture after Preview", `<form><input name="a"><button lvt-on:click="preview">x</button>${picture}</form>`, ["submit"]],
    ["a picture outside", `<form id="f"><input name="a"><button lvt-on:click="preview">x</button></form><input type="image" form="f">`, ["submit"]],
    ["a disabled picture", `<form><input name="a"><button lvt-on:click="preview">x</button><input type="image" disabled></form>`, ["preview"]],
    ["the picture of a different form", `<form><input name="a"><button lvt-on:click="preview">x</button></form><form>${picture}</form>`, ["preview"]],
  ])("Enter in a form without a name, with %s", (_name, html, want) => {
    page(html);
    press($("[name=a]"), "Enter");
    expect(actions()).toEqual(want);
  });

  it("the submit buttons of a form have the sequence of the page, with its pictures", () => {
    page(`<input type="image" id="1" form="f"><form id="f"><button id="2"></button><input name="querySelectorAll"><input type="image" id="3"><input type="submit" id="4"><button type="button"></button></form><button id="5" form="f"></button><form><input type="image"></form>`);
    expect(submitButtons($("#f") as unknown as HTMLFormElement).map((el) => el.id)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("Enter clicks the first button of the form, also if it is outside", () => {
    page(`<button form="f" name="first" type="submit">x</button><form id="f"><input name="a"><button name="second">y</button></form><button form="f" name="third">z</button>`);
    key($("input"), "keydown", { key: "Enter" });
    fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
    fire($("[name=first]"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    key($("input"), "keydown", { key: "Enter", repeat: true });
    fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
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

    it("a browser that sends it, and the form belongs to the browser: both", () => {
      step(radios, "lvt-form:no-intercept");
      key($("input"), "keydown", { key: "Enter" });
      fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
      $<HTMLFormElement>("form").requestSubmit();
      wait(0);
      key($("input"), "keyup", { key: "Enter" });
      wait(0);
      expect([actions(), posted.length]).toEqual([["next"], 1]);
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
      expect([actions(), seen, posted.length, requests.mock.calls.length]).toEqual([[], 1, 1, 0]);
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

  it("if a listener of the window that is newer than ours cancels the click, the action is out", () => {
    dialog();
    window.addEventListener("click", (e) => e.preventDefault(), { signal: end.signal });
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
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
    ["a sign-out", signOut, ["bye"]],
    ["a sign-out that stops its submit", () => signOut("", `onsubmit="event.stopPropagation()"`), ["bye"]],
    ["a dialog", dialog, ["cancel", "save"]],
    ["a dialog that stops its submit", () => dialog("", `onsubmit="event.stopPropagation()"`), ["cancel"]],
  ])("the page cancels the submit of %s, checks, and sends the form with this button itself: a new act", (_name, show, expected) => {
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
    expect(actions()).toEqual(expected);
  });

  it("the page cancels and stops the submit of a dialog, and later sends the form with this button: a new act", () => {
    dialog();
    $("form").addEventListener("submit", (e) => (e.preventDefault(), e.stopPropagation()), { once: true });
    click($("button"));
    expect(result()).toEqual([["cancel"], 0]);
    $<HTMLFormElement>("form").requestSubmit($<HTMLButtonElement>("button"));
    expect(result()).toEqual([["cancel", "save"], 0]);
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

  it("the keyup went to a different window: a later key in a text field does not stop again", () => {
    page(`<i lvt-on:window:keydown="start" lvt-on:window:keyup="stop" lvt-key=" " lvt-mod:skip-when-typing></i><b tabindex="0"></b><input>`);
    key($("b"), "keydown", { key: " " });
    window.dispatchEvent(new Event("blur"));
    press($("input"), " ");
    expect(actions()).toEqual(["start"]);
  });

  it("on the window, the focus moves to a field that takes the key: the window still gets the keyup", () => {
    page(`<i lvt-on:window:keydown="start" lvt-on:window:keyup="stop" lvt-key=" "></i><b tabindex="0"></b><input lvt-on:keyup="own" lvt-key=" ">`);
    key($("b"), "keydown", { key: " " });
    key($("input"), "keyup", { key: " " });
    expect(actions()).toEqual(["start", "own", "stop"]);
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

  it("the last action of a throttle goes only for the value of a field", () => {
    talk("div", `lvt-key=" "`, `lvt-on:mousemove="move" lvt-mod:throttle="100"`);
    for (let i = 0; i < 2; i++) fire(el(), new MouseEvent("mousemove", { bubbles: true }));
    press(el(), " ");
    wait(100);
    expect(actions()).toEqual(["move", "start", "stop"]);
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

describe("data-lvt-redact", () => {
  it("counts on a field, and not on a form", () => {
    page(`<form data-lvt-redact><input name="a"></form><input id="b" name="b" data-lvt-redact>`, withChange);
    type($("input"), "x");
    type($("#b"), "y");
    wait(1000);
    expect(data()).toEqual([{ a: "x" }]);
  });

  it("no value of it goes into the address", () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    page(`<form action="/search"><input name="q" value="SECRET" data-lvt-redact><button>x</button></form>`);
    click($("button"));
    expect([actions(), posted]).toEqual([["submit"], []]);
    expect(JSON.stringify(data())).not.toContain("SECRET");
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
      expect(data()).toEqual([{ m: "a", opt: true }, { m: "b", opt: true }]); // a checkbox goes also if it is disabled, as before
    });

    it("a text in a different form changes nothing", () => {
      page(`<form name="post"><input name="m"><button>s</button><fieldset><input name="n"></fieldset></form><form><input id="o"></form>`, waits);
      click($("button"));
      type($("#o"), "x");
      click($("button"));
      expect(actions()).toEqual(["post"]);
    });
  });

  describe("a button with disable-with and the focus", () => {
    /** The browser takes the focus away from a disabled element. */
    const lock = () => {
      const button = document.activeElement as HTMLButtonElement;
      button.disabled = false; // jsdom does not take the focus from a disabled element
      button.blur();
      button.disabled = true;
    };

    it.each([
      ["outside a form it gets its focus back after the answer, and this is no act", `<button name="inc" lvt-form:disable-with="Wait">+1</button>`, true],
      ["in a form it does not, because Space can pay a second time", `<form><button name="inc" lvt-form:disable-with="Wait">+1</button></form>`, false],
    ])("%s", (_name, html, hasFocus) => {
      page(`<p lvt-on:focusin="near">${html}</p>`, waits);
      $("button").setAttribute("lvt-on:focus", "focus");
      events.scan($("p"));
      press($("button"), "Enter");
      lock();
      expect(document.activeElement).toBe(document.body);
      sent = sent.filter((act) => act.action === "inc");
      events.end(sent[0].id, { success: true, errors: {} });
      expect(document.activeElement).toBe(hasFocus ? $("button") : document.body);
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

  it("No starts no throttle", () => {
    page(`<b lvt-on:click="b" data-confirm="?" lvt-mod:throttle="100"></b>`);
    answer(false);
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
    other.add(body());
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
    events.update(openRecord);
    wait(150);
    expect(data()).toEqual([{ body: "for record 1", id: "1" }]);
  });

  it.each([
    ["a submit of a different form", `<form name="cancel"><button id="x">x</button></form>`, () => click($("#x")), ["draft", "cancel"]],
    ["a key with lvt-key", `<i lvt-on:window:keydown="close" lvt-key="Escape"></i>`, () => press(body(), "Escape"), ["draft", "close"]],
    ["a choice", `<select name="s" lvt-on:change="show"><option>a<option>b</select>`, () => choose($("select"), "b"), ["draft", "show"]],
    ["a double click", `<p id="x" lvt-on:dblclick="edit"></p>`, () => fire($("#x"), new MouseEvent("dblclick", { bubbles: true })), ["draft", "edit"]],
    ["the pointer on a link sends nothing, because the answer can move the link away", `<a id="x" href="/2">x</a>`, () => fire($("#x"), new MouseEvent("pointerdown", { bubbles: true })), []],
    ["a click on a link whose event a script of the page hides", `<a id="x" href="/2" onclick="event.stopPropagation()">x</a>`, () => click($("#x")), ["draft"]],
    ["a link that a script of the page stops", `<a id="x" href="/2" onclick="event.preventDefault()">x</a>`, () => click($("#x")), []],
    ["a link to #", `<a id="x" href="#">x</a>`, () => click($("#x")), []],
    ["a link to a part of this page", `<a id="x" href="/here?a=1#part">x</a>`, () => click($("#x")), []],
    ["a link to javascript:", `<a id="x" href="javascript:void 0">x</a>`, () => click($("#x")), []],
    ["a link without a real address", `<a id="x" href="http://[">x</a>`, () => click($("#x")), []],
    ["a link that opens a new tab", `<a id="x" href="/2" target="_blank">x</a>`, () => click($("#x")), []],
    ["a click with Ctrl on a link", `<a id="x" href="/2">x</a>`, () => click($("#x"), { ctrlKey: true }), []],
    ["a link where the user answers No", `<a id="x" href="/2" data-confirm="?">x</a>`, () => (answer(false), click($("#x"))), []],
    ["the keyboard on a link", `<a id="x" href="/2">x</a>`, () => press($("#x"), "Enter"), ["draft"]],
    ["a link that the client follows", `<a id="x" href="/2">x</a>`, () => {
      const remove = listenLast("click", (e) => !isCancelled(e) && e.preventDefault());
      click($("#x"));
      remove();
    }, ["draft"]],
    ["a link in a different part of the page", ``, () => {
      document.body.insertAdjacentHTML("beforeend", `<a id="x" href="/2">x</a>`);
      click($("#x"));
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

  it("go before a different action that has the text, but not all its data", () => {
    page(`<p data-id="1" lvt-on:input="draft" lvt-mod:debounce="100"><input name="tag" lvt-on:keydown="add" lvt-key="Enter"></p>`);
    type($("input"), "milk");
    press($("input"), "Enter");
    expect(sent.map((act) => [act.action, act.data])).toEqual([["draft", { id: "1", tag: "milk" }], ["add", { tag: "milk" }]]);
  });

  it("a form with a pause: Enter, and then more text: only the submit, with the text of now", () => {
    page(`<form name="save" lvt-on:input="draft" lvt-mod:debounce="100"><input name="t"></form>`);
    type($("input"), "a");
    press($("input"), "Enter");
    type($("input"), "ab");
    wait(1000);
    expect(sent.map((act) => [act.action, act.data])).toEqual([["save", { t: "ab" }]]);
  });

  it("a form with a pause: Enter, more text, and a click elsewhere: the submit takes the text along", () => {
    page(`<form name="save" lvt-on:input="draft" lvt-mod:debounce="100"><input name="t"></form><b lvt-on:click="next">x</b>`);
    type($("input"), "a");
    press($("input"), "Enter");
    type($("input"), "ab");
    click($("b"));
    expect(sent.map((act) => [act.action, act.data])).toEqual([["save", { t: "ab" }], ["next", {}]]);
  });

  it("a waiting submit is not dropped, although the next one has all its values", () => {
    page(`<form name="save" lvt-mod:debounce="100"><input name="t"><button name="send">x</button></form>`);
    $<HTMLFormElement>("form").requestSubmit();
    click($("button"));
    wait(1000);
    expect(actions()).toEqual(["save", "send"]);
  });

  it("Change() hears a field whose page stops the event", () => {
    page(`<p oninput="event.stopPropagation()"><input name="t"></p>`, withChange);
    type($("input"), "a");
    wait(1000);
    expect(sent.map((act) => [act.action, act.data])).toEqual([["change", { t: "a" }]]);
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
    events.update(openRecord);
    type(body(), "for record 2");
    expect(data()).toEqual([{ body: "for record 1", id: "1" }]);
    wait(150);
    expect(data().slice(1)).toEqual([{ body: "for record 2", id: "2" }]);
  });

  it.each([
    ["a different text", openRecord, ["draft", "save"]],
    ["only a new key: the server gave the record its id", () => $("b").setAttribute("data-key", "2"), ["save"]],
  ])("before a submit, and the server showed %s", (_name, open, expected) => {
    page(`<form name="save"><b data-key="1">${editor}</b><button>x</button></form>`);
    type(body(), "same");
    events.update(open);
    click($("button"));
    expect(actions()).toEqual(expected);
    expect(data()[0]).toMatchObject({ body: "same", id: "1" });
  });

  describe("and a reset of the form", () => {
    const draft = `<input name="q" value="old" lvt-on:input="draft" lvt-mod:debounce="100">`;
    const form = (more = "") => `<form id="f">${draft}<button type="reset" ${more}>x</button></form>`;

    it.each([
      ["a click", () => click($("button"))],
      ["a script", () => $<HTMLFormElement>("form").reset()],
    ])("a text that the user threw away does not go out, but the text of now: %s", (_name, act) => {
      page(form());
      type($("input"), "gone");
      act();
      wait(1000);
      expect([data(), $("input").value]).toEqual([[{ q: "old" }], "old"]);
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

  it("Enter in a field with lvt-on:change sends both, as each event for itself", () => {
    page(`<form name="save"><input name="a" lvt-on:change="rename"><button>x</button></form>`);
    type($("input"), "new");
    press($("input"), "Enter");
    wait(100);
    expect(sent).toMatchObject([{ action: "rename", data: { a: "new" } }, { action: "save", data: { a: "new" } }]);
    type($("input"), "newer");
    leave();
    expect(actions()).toEqual(["rename", "save", "rename"]);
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
  it("a form with lvt-on:input sends only the last text, with all its fields", () => {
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
    expect(sent.slice(1).map((act) => act.data)).toEqual([{ q: "abcd", tag: "tt", only: false }]);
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
    [`<input name="a" autocomplete="new-password">`, true], // often only against the suggestions of the browser
    [`<input name="a" data-lvt-redact>`, false],
    [`<input name="a"><i><input type="hidden" name="a" data-lvt-redact="b"></i>`, false],
    [`<form lvt-form:no-intercept><input name="a"></form>`, false],
    [`<form method="get" action="/search"><input name="a"><button>x</button><input type="image" name="i"></form>`, false],
    [`<form id="f" method="get" action="/search"><input name="a"><button>x</button></form><button form="f" name="find">y</button>`, true],
    [`<form><input name="a"><button formaction="/search">x</button></form>`, false],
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

    it("a checkbox whose click has an action: each event for itself", () => {
      page(`<main lvt-on:change="dirty"><input type="checkbox" name="c" lvt-on:click="toggle"></main>`, withChange);
      click($("input"));
      expect(actions()).toEqual(["toggle", "dirty", "change"]);
    });

    it("the text of a submit is not sent again", () => {
      page(`<form name="f" lvt-on:input="dirty"><input name="title" value="x"><button>x</button></form>`, withChange);
      type($("input"), "ab");
      click($("button"));
      wait(300);
      expect(actions()).toEqual(["dirty", "f"]);
    });
  });

  it("a data-* of the field does not replace its text", () => {
    page(`<input name="title" data-title="old">`, withChange);
    type($("input"), "new");
    wait(300);
    expect(data()).toEqual([{ title: "new" }]);
  });

  // As M4b: a date or a number that is typed only in part is an edit, and the client does not save it.
  it.each([
    ["a part of a date goes away", true, []],
    ["a date is cleared completely", false, [{ d: "" }]],
  ])("%s", (_, badInput, sends) => {
    page(`<input type="date" name="d" value="2026-01-02">`, withChange);
    Object.defineProperty($("input"), "validity", { value: { badInput } }); // jsdom has no parts of a date
    type($("input"), "");
    wait(300);
    expect(data()).toEqual(sends);
  });

  it("an update takes a half-typed date away in the pause: nothing goes out", () => {
    page(`<input type="date" name="d">`, withChange);
    Object.defineProperty($("input"), "validity", { value: { badInput: true } });
    type($("input"), "");
    events.update(() => (root.innerHTML = ""));
    wait(300);
    expect(sent).toEqual([]);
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
    expect(data()).toEqual([{ value: "61977923", n: "Infinity", ok: "true", zip: "90210", "lvt-target": "#x" }]);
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

  it("disabled fields are not in the data, as in HTML, but a checkbox is, as before", () => {
    page(`<form name="f"><input type="checkbox" name="lock" checked disabled><select name="d" multiple disabled><option selected>1</select>
      <fieldset disabled><select name="s" multiple><option selected>1</select><input name="t" value="1"></fieldset><button>x</button></form>`);
    click($("button"));
    expect(data()).toEqual([{ lock: true }]);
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
      <input type="file" name="file"><input name="save" value="not sent, as before">
      <button name="save" value="9" data-id="3">x</button></form>`);
    click($("button"));
    const { data: got, submitter } = sent[0];
    expect(Object.entries(got).sort()).toEqual(
      Object.entries({ t: "007", n: ["1", "2"], c: false, s: ["x"], e: [], r: "2", value: "9", id: "3" }).sort()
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

  it.each(["data-value", "value"])("a debounced change goes with the last %s of its element", (name) => {
    page(`<input type="checkbox" ${name}="apple" lvt-on:change="toggle" lvt-mod:debounce="100">`);
    click($("input"));
    $("input").setAttribute(name, "pear");
    click($("input"));
    wait(100);
    expect(data()).toEqual([{ value: "pear" }]);
  });

  it.each(["change", "input"])("a checkbox with a value and its own lvt-on:%s says which one the user clicked, also in a form", (event) => {
    const box = (id: number) => `<input type="checkbox" name="id" value="${id}" lvt-on:${event}="toggle">`;
    page(`<form name="f">${box(11)}${box(12)}<button>x</button></form>`);
    for (const id of [11, 12, 11]) click($(`[value="${id}"]`));
    click($("button"));
    expect(data()).toEqual([{ id: "11" }, { id: "12" }, { id: "11" }, { id: ["12"] }]);
  });

  it("the label of an <input type=submit> goes as its value", () => {
    page(`<form name="f"><input name="value" value="text"><input type="submit" value="Save"></form>`);
    click($("[type=submit]"));
    expect(data()).toEqual([{ value: "Save" }]);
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
  it("finds each name on one page, also next to a name that no event can have", () => {
    page(`<p id="p" lvt-on:click="c" lvt-on:mouseenter="m" lvt-on:my-event="e"><b lvt-on:a"b="q" lvt-on:paste="p" lvt-on:mouseenter="n">x</b></p>`);
    for (const name of ["mouseenter", "my-event", "paste"]) fire($("b"), new Event(name, { bubbles: name !== "mouseenter" }));
    expect(actions()).toEqual(["n", "e", "p"]);
    $("#p").setAttribute("lvt-on:my-other", "o");
    events.scan($("#p"), true);
    fire($("#p"), new Event("my-other"));
    expect(actions()).toEqual(["n", "e", "p", "o"]);
  });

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
      ["shows a different record", () => (($("[name=id]").value = "2"), ($("input").value = "of 2"), other.add($("input")))],
      ["is gone", () => $("form").remove()],
      ["lost its button", () => $("button").remove()],
      ["is not valid now", () => $("input").setCustomValidity("no"), 1],
    ])("of a form that waited and %s: the text goes out alone, and the console names the form", (_name, change, tries = 0) => {
      page(late, refuses);
      type($("input"), "text");
      click($("button"));
      events.update(change as () => void);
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
    ["e7", `${row}<select lvt-on:change="a"></select>`, () => click($("select"))],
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
    expect(actions()).toEqual(["b"]);
    expect(lost).toEqual([$("label")]);
  });
});

describe("habits of the client before events/", () => {
  describe("the server gives a new record its id while the user types on", () => {
    const form = `<form lvt-on:input="draft" lvt-mod:debounce="100" data-key="new"><input name="body"><input type="hidden" name="id" value=""></form>`;

    it("the save has the new id, if the text stays", () => {
      page(form);
      type($("[name=body]"), "Hell");
      events.update(() => {
        $("[name=id]").value = "7";
        $("form").setAttribute("data-key", "7");
      });
      wait(100);
      expect(data()).toEqual([{ body: "Hell", id: "7" }]);
    });

    it.each([
      ["brings a text that this page never sent", () => void other.add($("[name=body]"))],
      ["shows a different text", () => void ($("[name=body]").value = "of 8")],
    ])("the save has the old id, if the server %s", (_name, show) => {
      page(form);
      type($("[name=body]"), "Hell");
      events.update(() => {
        show();
        $("[name=id]").value = "8";
      });
      wait(100);
      expect(data()).toEqual([{ body: "Hell", id: "" }]);
    });

    it("a number that the server writes in the same form goes as it is now", () => {
      page(`<form lvt-on:input="draft" lvt-mod:debounce="100"><input name="qty"><input name="total" value="0"></form>`);
      type($("[name=qty]"), "12");
      events.update(() => {
        $("[name=total]").value = "100";
        other.add($("[name=total]"));
      });
      wait(100);
      expect(data()).toEqual([{ qty: "12", total: "100" }]);
    });
  });

  it.each([
    ["a checkbox with its own change", `<input type="checkbox" name="c" lvt-on:change="own">`, "change"],
    ["a button with its own click", `<button type="button" lvt-on:click="own">x</button>`, "click"],
  ])("%s, and a script that sends its form: both go, also with the keyboard", (_name, html, event) => {
    page(`<form name="save">${html}</form>`);
    const el = $("form > *");
    el.addEventListener(event, () => $<HTMLFormElement>("form").requestSubmit());
    press(el, " ");
    expect(actions().sort()).toEqual(["own", "save"]);
  });

  it.each([
    ["the page clears the field at its submit", () => window.addEventListener("submit", () => ($("input").value = ""), { signal: end.signal }), ""],
    ["the user types on before the key goes up", () => {}, "abd"],
  ])("a field names Enter for keyup, and %s: the action has the text of the submit", (_name, prepare, later) => {
    page(`<form name="send"><input name="q" lvt-on:keyup="done" lvt-key="Enter"><button>x</button></form>`);
    prepare();
    type($("input"), "ab");
    key($("input"), "keydown", { key: "Enter" });
    fire($("input"), new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
    fire($("button"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    if (later) $("input").value = later;
    key($("input"), "keyup", { key: "Enter" });
    wait(0);
    expect(sent.map((act) => [act.action, act.data])).toEqual([["done", { q: "ab" }]]);
  });

  it("Change() hears a custom element, and a field that a script hides later", () => {
    page(`<x-input name="a"></x-input><input name="date">`, withChange);
    const custom = Object.assign($("x-input"), { value: "hey" });
    fire(custom, new Event("input", { bubbles: true }));
    wait(300);
    $("[name=date]").type = "hidden";
    type($("[name=date]"), "2026-05-02");
    wait(300);
    expect(data()).toEqual([{ a: "hey" }, { date: "2026-05-02" }]);
  });

  it("Change() hears a field that a script moved out of the root", () => {
    page(`<input name="a">`, withChange);
    document.body.append($("[name=a]"));
    type($("[name=a]"), "x");
    wait(300);
    expect(data()).toEqual([{ a: "x" }]);
  });

  it("a script adds an element and sends its event at once", () => {
    page(`<p></p>`);
    $("p").innerHTML = `<select name="x" lvt-on:change="pick"><option>1</select>`;
    $("select").dispatchEvent(new Event("change", { bubbles: true }));
    expect(actions()).toEqual(["pick"]);
  });

  it("a hidden default and one value of a script are no list", () => {
    page(`<form name="save"><input type="hidden" name="agree" value="false"><button>x</button></form>`);
    const Native = FormData; // jsdom has no event "formdata"
    jest.spyOn(globalThis, "FormData").mockImplementation((form) => {
      const values = new Native(form);
      values.append("agree", "true");
      return values;
    });
    click($("button"));
    expect(data()).toEqual([{ agree: "true" }]);
  });

  it("a throttle counts each kind of event for itself", () => {
    page(`<b tabindex="0" lvt-on:click="next" lvt-on:keydown="next" lvt-key="ArrowRight" lvt-mod:throttle="300">x</b>`);
    click($("b"));
    press($("b"), "ArrowRight");
    click($("b"));
    expect(actions()).toEqual(["next", "next"]);
  });

  it("the timer of a throttle is late: the last value goes one time", () => {
    page(`<input name="a" lvt-on:input="save" lvt-mod:throttle="100">`);
    type($("input"), "1");
    type($("input"), "2");
    jest.spyOn(performance, "now").mockReturnValue(performance.now() + 150);
    type($("input"), "3");
    wait(1000);
    expect(data()).toEqual([{ a: "1" }, { a: "3" }]);
  });

  it.each([
    ["a script writes it", () => ($("[name=m]").value = "two"), "two"],
    ["it has the same text", () => type($("[name=m]"), "one"), "one"],
  ])("a second message while the first one waits, and its <fieldset> has only options: %s", (_name, write, text) => {
    page(`<form name="send"><input name="m" value="one"><button>x</button><fieldset><input name="opt" value="1"></fieldset></form>`, waits);
    click($("button"));
    click($("button")); // a double click
    write();
    click($("button"));
    expect(data()).toEqual([{ m: "one", opt: "1" }, { m: text, opt: "1" }]);
  });

  it.each(["f", "add"])("the page stops an Enter in the form %s: its action goes before the one of the next key", (form) => {
    page(`<form name="${form}"><input name="q" lvt-on:input="draft" lvt-on:keydown="add" lvt-key="Enter"><button>x</button></form>`);
    window.addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault(), { signal: end.signal });
    key($("input"), "keydown", { key: "Enter" });
    key($("input"), "keydown", { key: "d" });
    type($("input"), "d");
    key($("input"), "keyup", { key: "Enter" });
    expect(actions()).toEqual(["add", "draft"]);
  });

  it.each([
    ["for=", `<form name="save"><label for="b" lvt-on:click="track">Save it</label><button id="b">x</button></form>`],
    ["around it", `<form name="save"><label lvt-on:click="track">Save it<input type="submit" id="b"></label></form>`],
  ])("a label of a submit button with an action, %s: both go", (_name, html) => {
    page(html);
    click($("label"));
    expect(actions().sort()).toEqual(["save", "track"]);
  });

  it.each(["input", "change", "click", "submit"])("an event %s of a script that does not bubble sends nothing", (name) => {
    page(`<form lvt-on:submit="a"><input lvt-on:input="a" lvt-on:change="a" lvt-on:click="a"></form>`);
    $(name === "submit" ? "form" : "input").dispatchEvent(new Event(name));
    wait(0);
    expect(actions()).toEqual([]);
  });

  it("No on a label keeps its checkbox without a tick", () => {
    answer(false);
    page(`<label lvt-on:click="all" data-confirm="Sure?"><input type="checkbox"> all</label>`);
    click($("label"));
    expect([actions(), $("input").checked, confirm.mock.calls.length]).toEqual([[], false, 1]);
  });

  it.each([
    ["the form", `<form name="f" data-confirm="?"><button>x</button></form>`],
    ["the button", `<form name="f"><button data-confirm="?">x</button></form>`],
  ])("before the connection, a question on %s comes before the browser sends the form", (_name, html) => {
    page(html, { ready: () => false });
    answer(false);
    click($("button"));
    expect([actions(), posted]).toEqual([[], []]);
    answer(true);
    click($("button"));
    expect([actions(), posted]).toEqual([[], ["form"]]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  describe("a pause, and the server shows a different row in the same element", () => {
    const show = () =>
      events.update(() => {
        $("[data-id]").setAttribute("data-id", "2");
        if ($("[name=id]")) $("[name=id]").value = "2";
      });

    it.each([
      ["a click", `<button name="delete" data-id="1" lvt-mod:debounce="100">x</button>`, () => click($("button"))],
      ["a key", `<b tabindex="0" lvt-on:keydown="delete" lvt-key="x" data-id="1" lvt-mod:debounce="100">x</b>`, () => press($("b"), "x")],
      ["a checkbox with an action of its own", `<input type="checkbox" lvt-on:change="done" data-id="1" lvt-mod:debounce="100">`, () => click($("input"))],
      ["a button of a form", `<form name="list" lvt-mod:debounce="100"><button name="delete" data-id="1">x</button></form>`, () => click($("button"))],
    ])("%s acts on the row that the user saw", (_name, html, act) => {
      page(html);
      act();
      show();
      wait(100);
      expect(data()).toMatchObject([{ id: "1" }]);
    });
  });

  it("two private fields, and an update takes one mark away: no value goes out", () => {
    page(`<form name="f" lvt-mod:debounce="100"><input name="a" data-lvt-redact><input name="b" data-lvt-redact><button>x</button></form>`);
    type($("[name=a]"), "SECRET");
    click($("button"));
    events.update(() => $("[name=a]").removeAttribute("data-lvt-redact"));
    wait(100);
    expect(actions()).toEqual(["f"]);
    expect(JSON.stringify(data())).not.toContain("SECRET");
  });

  it.each([
    ["", () => {}],
    [", also a second one", () => events.update(() => ($("[name=a]").value = "of 3"))],
  ])("an update shows a different record and makes a field private%s: no value goes out", (_name, before) => {
    page(`<form name="f" lvt-mod:debounce="100"><input name="a"><button>x</button></form>`);
    type($("input"), "SECRET");
    click($("button"));
    before();
    events.update(() => {
      $("input").setAttribute("data-lvt-redact", "");
      $("input").value = "of 2";
    });
    wait(100);
    expect(data()).toEqual([{ a: { redacted: true, field: "a" } }]);
  });

  it.each([
    ["data-lvt-redact", (el: HTMLInputElement) => el.setAttribute("data-lvt-redact", "")],
    ["type=password", (el: HTMLInputElement) => (el.type = "password")],
    ["autocomplete", (el: HTMLInputElement) => (el.autocomplete = "cc-number")],
  ])("a field gets %s while its save with Change() waits: nothing goes out", (_name, hide) => {
    page(`<input name="a">`, withChange);
    type($("input"), "SECRET");
    hide($("input"));
    wait(1000);
    expect(sent).toEqual([]);
  });

  it.each(["lvt-form:no-intercept", "action"])("the form of a field gets %s while its save with Change() waits: nothing goes out", (name) => {
    page(`<form name="f" method="post"><input name="a"></form>`, withChange);
    type($("input"), "SECRET");
    $("form").setAttribute(name, name === "action" ? "https://example.com/" : "");
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("each character starts the pause of Change() again, and the save has the last text", () => {
    page(`<input name="a" lvt-mod:debounce="100"><input name="b" lvt-mod:debounce="100">`, withChange);
    type($("[name=a]"), "o");
    type($("[name=b]"), "x");
    wait(60);
    type($("[name=a]"), "on");
    wait(60);
    expect(data()).toEqual([{ b: "x" }]);
    wait(40);
    expect(data()).toEqual([{ b: "x" }, { a: "on" }]);
  });

  it("a password that a script shows in a new element does not go to Change()", () => {
    page(`<form name="login"><input type="password" name="pw"></form>`, withChange);
    $("form").innerHTML = `<input type="text" name="pw">`;
    type($("input"), "SECRET");
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("the value of a button arrives, also with lvt-on:click", () => {
    page(`<form><button type="button" lvt-on:click="pick" value="7" data-n="1">x</button></form>`);
    click($("button"));
    expect(data()).toEqual([{ value: "7", n: "1" }]);
  });

  it("a button in a dialog has an action of its own: the question of the form still comes before the dialog closes", () => {
    page(`<dialog open><form method="dialog" data-confirm="Sure?"><button lvt-on:click="cancel">x</button></form></dialog>`);
    answer(false);
    expect(click($("button")).defaultPrevented).toBe(false);
    expect([actions(), confirm.mock.calls.length, posted]).toEqual([["cancel"], 1, []]);
  });

  it("the action of an Enter opens a dialog, and its button gets the click: the dialog stays", () => {
    page(`<input lvt-on:keydown="add" lvt-key="Enter"><dialog><form method="dialog"><button name="yes">x</button></form></dialog>`, {
      send: (act) => {
        sent.push(act);
        $("button").focus();
      },
    });
    press($("input"), "Enter");
    expect([actions(), posted]).toEqual([["add"], []]);
  });

  it("the answer to a first submit empties the form while a second one waits for its pause: it takes the new id", () => {
    page(`<form name="save" lvt-mod:debounce="100"><input name="body"><input type="hidden" name="id"><button>x</button></form>`, { ...waits, isOther: () => true });
    type($("input"), "Hel");
    click($("button"));
    wait(100);
    type($("input"), "Hell");
    click($("button"));
    $("input").setAttribute("value", "Hell"); // the server knows it already
    events.end(sent[0].id, { success: true, errors: {} });
    $("[name=id]").value = "7";
    wait(100);
    expect(data()).toEqual([{ body: "Hel", id: "" }, { body: "Hell", id: "7" }]);
  });

  it("an update replaces the field of a form that waits: the typed text goes out with its record", () => {
    page(`<form name="save" lvt-mod:debounce="100"><p><input name="body"></p><input type="hidden" name="id" value="1"><button>x</button></form>`);
    type($("input"), "for one");
    click($("button"));
    events.update(() => {
      $("p").innerHTML = `<input name="body" value="of two">`;
      $("[name=id]").value = "2";
    });
    wait(100);
    expect(data()).toEqual([{ body: "for one", id: "1" }]);
  });

  it.each([
    ["replaces", `<input type="checkbox" name="done" value="8">`],
    ["removes", ""],
  ])("an update %s a ticked checkbox whose save waits: the save keeps its record", (_name, html) => {
    page(`<form lvt-on:input="save" lvt-mod:debounce="100"><p><input type="checkbox" name="done" value="7"></p><input name="t"></form>`);
    click($("[name=done]"));
    type($("[name=t]"), "x");
    events.update(() => ($("p").innerHTML = html));
    wait(100);
    expect(data()).toEqual([{ done: "7", t: "x" }]);
  });

  it("the user clicks into an <iframe> while a button waits: the button does not take the focus back", () => {
    page(`<button name="pay" lvt-form:disable-with="Wait">x</button><iframe tabindex="0"></iframe>`, waits);
    $("button").focus();
    click($("button"));
    const active = jest.spyOn(document, "activeElement", "get").mockReturnValue($("iframe"));
    const focus = jest.spyOn($("button"), "focus");
    events.end(sent[0].id, { success: true, errors: {} });
    expect(focus).not.toHaveBeenCalled();
    active.mockRestore();
  });

  it("an update removes a checkbox without a form whose save waits: the save goes out, and so do the others", () => {
    page(`<p><input type="checkbox" name="done" value="7"></p><input name="t">`, withChange);
    type($("[name=t]"), "x");
    click($("[name=done]"));
    events.update(() => ($("p").innerHTML = ""));
    wait(1000);
    expect(data()).toEqual(expect.arrayContaining([{ t: "x" }, { done: "7" }]));
  });

  it.each([
    `<div lvt-on:keydown="start" lvt-on:keyup="stop" lvt-key=" "><input type="checkbox"></div>`,
    `<div lvt-on:keydown="start" lvt-key=" "><input type="checkbox" lvt-on:keyup="stop" lvt-key=" "></div>`,
  ])("Space on a checkbox with an action for keydown and one for keyup: the start goes before the stop: %s", (html) => {
    page(html);
    press($("input"), " ");
    wait(0);
    expect(actions()).toEqual(["start", "stop"]);
  });

  it("a checkbox in a row, and the list listens to input: the row still gets nothing", () => {
    page(`<ul lvt-on:input="draft"><li lvt-on:click="open"><input type="checkbox" name="a" lvt-on:change="toggle"></li></ul>`);
    click($("input"));
    wait(0);
    expect(actions()).toEqual(["draft", "toggle"]);
  });

  it("a paused change goes, and the text of a different field keeps its own pause", () => {
    page(`<input name="a" lvt-on:change="a" lvt-mod:debounce="100"><input name="b" lvt-on:input="b" lvt-mod:debounce="300">`);
    type($("[name=a]"), "x");
    type($("[name=b]"), "y");
    $("[name=a]").value = "z";
    fire($("[name=a]"), new Event("change", { bubbles: true }));
    wait(150);
    expect(actions()).toEqual(["a"]);
    wait(300);
    expect(actions()).toEqual(["a", "b"]);
  });

  it("a second attachEvents on a root takes the place of the first one, also when the first one ends later", () => {
    const first = new AbortController();
    root.innerHTML = `<button name="a">x</button>`;
    const one: string[] = [];
    const two: string[] = [];
    attachEvents(root, { send: (act) => void one.push(act.action), signal: first.signal });
    attachEvents(root, { send: (act) => void two.push(act.action), signal: end.signal });
    first.abort();
    click($("button"));
    expect([one, two]).toEqual([[], ["a"]]);
  });

  it("a hidden default beside a select with multiple is not in the list", () => {
    page(`<form name="f"><input type="hidden" name="s" value=""><select name="s" multiple><option selected>1<option selected>2</select><button>x</button></form>`);
    click($("button"));
    expect(data()).toEqual([{ s: ["1", "2"] }]);
  });

  const select = (...chosen: string[]) => `<select name="s" multiple>${["1", "2", "3"].map((v) => `<option${chosen.includes(v) ? " selected" : ""}>${v}`).join("")}</select>`;
  const hidden = (value: string) => `<input type="hidden" name="s" value="${value}">`;
  it.each([
    ["two choices, hidden after", select("1", "2") + hidden(""), ["1", "2"]],
    ["two choices, hidden before and after", hidden("0") + select("1", "2") + hidden("0"), ["1", "2"]],
    ["a choice with the value of the hidden field after it", select("1", "2") + hidden("1"), ["1", "2"]],
    ["a choice with the value of the hidden field before it", hidden("2") + select("1", "2"), ["1", "2"]],
    ["hidden between two selects", select("1") + hidden("0") + select("2", "3"), ["1", "2", "3"]],
    ["a text beside it", select("1", "2") + `<input name="s" value="own">` + hidden("0"), ["1", "2", "own"]],
    ["no choice, a default before", hidden("none") + select(), ["none"]],
    ["no choice, a default after", select() + hidden("none"), ["none"]],
    ["no choice, two defaults", hidden("a") + select() + hidden("b"), ["b"]],
    ["no choice, an empty default before", hidden("") + select(), []],
    ["no choice, an empty default after", select() + hidden(""), []],
  ])("a select with multiple: %s", (_name, html, want) => {
    page(`<form name="f">${html}<button>x</button></form>`);
    click($("button"));
    expect(data()).toEqual([{ s: want }]);
  });

  it("`send` gives the click of a submit button back: the submit goes", () => {
    page(`<form name="save"><button lvt-on:click="preview">x</button></form>`, {
      send: (act) => {
        sent.push(act);
        return act.action === "preview" ? false : undefined;
      },
    });
    click($("button"));
    expect(actions()).toEqual(["preview", "save"]);
  });

  it("an action for Enter that nothing beats goes, and also the click of a script", () => {
    page(`<div lvt-on:keydown="next" lvt-key="Enter"><button lvt-on:click="" type="button">x</button></div><p><button name="b">y</button></p>`);
    $("div button").addEventListener("click", () => $("p button").click());
    press($("div button"), "Enter");
    wait(0);
    expect(actions()).toEqual(["b", "next"]);
  });

  it("a keyup that never comes, as with Cmd on a Mac: the next press of the key sends the first one", () => {
    page(`<div lvt-on:keydown="play" lvt-key=" "><input type="checkbox"></div>`);
    key($("input"), "keydown", { key: " " });
    wait(1000);
    expect(actions()).toEqual([]);
    key($("input"), "keydown", { key: " " });
    expect(actions()).toEqual(["play"]);
  });

  it("a button with an action for its click and one for keyup: both go", () => {
    page(`<button name="go" lvt-on:keyup="stop" lvt-key="Enter">x</button>`);
    press($("button"), "Enter");
    expect(actions()).toEqual(["go", "stop"]);
  });

  it("a label with an action, and its checkbox with an action at a different place: both go", () => {
    page(`<label for="box" lvt-on:click="mark">x</label><p><input type="checkbox" id="box" lvt-on:change="toggle"></p>`);
    click($("label"));
    expect(actions().sort()).toEqual(["mark", "toggle"]);
  });

  it("a key on a button whose script clicks a different button: both go", () => {
    page(`<button type="button" lvt-on:click="one">1</button><button type="button" id="b" lvt-on:click="two">2</button>`);
    $("button").addEventListener("click", () => $("#b").click());
    press($("button"), "Enter");
    expect(actions().sort()).toEqual(["one", "two"]);
  });

  it("a custom element without `form` in a form of the browser does not go to Change()", () => {
    page(`<form lvt-form:no-intercept><x-input name="a"></x-input></form>`, withChange);
    fire(Object.assign($("x-input"), { value: "hey" }), new Event("input", { bubbles: true }));
    wait(1000);
    expect(sent).toEqual([]);
  });

  it("a field of an app inside the page goes only to this app, also if it came after the scan", () => {
    page(`<input name="a"><section><input name="a" id="inner"></section>`, withChange);
    const inner: string[] = [];
    attachEvents($("section"), { ...withChange, send: (act) => void inner.push(act.action), signal: end.signal });
    type($("#inner"), "x");
    wait(1000);
    expect([sent, inner]).toEqual([[], ["change"]]);
  });

  it("an error before the action goes out does not send a private form by the browser", () => {
    page(`<form name="f"><input name="a" value="SECRET" data-lvt-redact><button>x</button></form>`, {
      decided: () => {
        throw new Error("of a tool");
      },
    });
    const reported = jest.fn((e: Event) => e.preventDefault());
    window.addEventListener("error", reported, { signal: end.signal });
    click($("button"));
    expect([actions(), posted]).toEqual([[], []]);
    expect(reported).toHaveBeenCalled();
  });

  it("before the connection, a private value does not leave the browser", () => {
    page(`<form name="f"><input name="ssn" value="SECRET" data-lvt-redact><button>x</button></form>`, { ready: () => false });
    click($("button"));
    expect([actions(), posted]).toEqual([["f"], []]);
    expect(JSON.stringify(data())).not.toContain("SECRET");
  });
});

describe("an act that waits sends what the page shows when it goes", () => {
  const id = `<input type="hidden" name="id" value="">`;
  const byScript = (form: HTMLFormElement, name: string, value: string) => {
    $(`[name=${name}]`).value = value;
    form.requestSubmit();
  };
  const set = (name: string, value: string) => ($(`[name=${name}]`).value = value);

  it.each([
    ["a keyup on the form", `<form lvt-on:keyup="draft" lvt-mod:debounce="100">${id}<input name="body"></form>`, () => {
      type($("[name=body]"), "Hell");
      press($("[name=body]"), "l");
    }],
    ["an editor that writes a hidden field", `<form name="draft" lvt-mod:debounce="100">${id}<input type="hidden" name="body"></form>`, () => byScript($("form"), "body", "Hell")],
    ["a button that counts up", `<form name="draft" lvt-mod:debounce="100">${id}<input name="body" readonly></form>`, () => byScript($("form"), "body", "Hell")],
  ])("%s: the save has the new id", (_name, html, act) => {
    page(html);
    act();
    events.update(() => set("id", "7"));
    wait(100);
    expect(data()).toEqual([{ id: "7", body: "Hell" }]);
  });

  it("updates in the pause do not make many messages of one", () => {
    page(`<form name="qty" lvt-mod:debounce="100"><input type="hidden" name="v" value="0"><input name="n"></form><button lvt-on:click="like" lvt-mod:debounce="100" data-total="0">x</button>`);
    for (const n of ["1", "2", "3"]) {
      byScript($("form"), "n", n);
      click($("button"));
      events.update(() => {
        set("v", n);
        $("button").setAttribute("data-total", n);
      });
    }
    wait(100);
    // The button has the values that the user saw at the last click.
    expect(sent.map((act) => [act.action, act.data])).toEqual([["qty", { v: "3", n: "3" }], ["like", { total: "2" }]]);
  });

  it("the button of a form keeps its value, and the form has its new id", () => {
    page(`<form name="save" data-key-of="old" lvt-mod:debounce="100">${id}<button value="1" data-row="1">x</button></form>`);
    click($("button"));
    events.update(() => {
      set("id", "7");
      $("form").setAttribute("data-key-of", "new");
      $("button").value = "2";
      $("button").setAttribute("data-row", "2");
    });
    wait(100);
    expect(data()).toEqual([{ id: "7", "key-of": "new", value: "1", row: "1" }]);
  });

  it.each([
    ["the client says so", { isOther: () => false }, "Hell", ["7"]],
    ["the client does not know the field, and another field waits", {}, "", ["7"]],
  ])("the server cleans up the text of a save and gives an id: %s", (_name, more, later, ids) => {
    page(`<form lvt-on:input="draft" lvt-mod:debounce="100">${id}<input name="title"><input name="body"></form>`, more);
    type($("[name=title]"), "My ");
    wait(100);
    type($(later ? "[name=title]" : "[name=body]"), later || "x");
    events.update(() => {
      set("id", "7");
      set("title", "My");
    });
    wait(100);
    expect(data().slice(1)).toMatchObject(ids.map((of) => ({ id: of, title: "My" })));
  });

  describe("a different record, and its page keeps the text of the user", () => {
    const form = (event: string) => `<form lvt-on:${event}="draft" lvt-mod:debounce="100"><input type="hidden" name="id" value="1"><input name="title"><input name="body"></form>`;

    it.each(["input", "keyup"])("another field that the user changed shows it: %s", (event) => {
      page(form(event));
      type($("[name=title]"), "one");
      press($("[name=title]"), "e");
      wait(100);
      type($("[name=body]"), "of one");
      press($("[name=body]"), "e");
      events.update(() => {
        set("id", "2");
        set("title", "two");
        other.add($("[name=title]"));
      });
      wait(100);
      expect(data()[1]).toEqual({ id: "1", title: "one", body: "of one" });
    });

    it("a different person changed only this field: it is the same record", () => {
      page(form("input"));
      type($("[name=title]"), "mine");
      wait(100);
      type($("[name=body]"), "text");
      events.update(() => {
        set("title", "of Bob");
        other.add($("[name=title]"));
      });
      wait(100);
      expect(data()[1]).toEqual({ id: "1", title: "of Bob", body: "text" });
    });
  });

  it("an update puts a new field in a row that stays: the save has its own row", () => {
    page(`<p data-id="1" lvt-on:input="save" lvt-mod:debounce="100"><input name="t"></p>`);
    type($("input"), "of one");
    events.update(() => {
      $("p").innerHTML = `<input name="t" value="two">`;
      $("p").setAttribute("data-id", "2");
    });
    wait(100);
    expect(data()).toEqual([{ t: "of one", id: "1" }]);
  });

  it("the server writes in a field: its own save goes away, but not a submit", () => {
    let isClean = false; // the answer to the save of the field
    page(`<form name="save" lvt-mod:debounce="100"><input name="t"><button>x</button></form>`, { ...withChange, isOther: () => (isClean ? false : undefined) });
    type($("input"), "My ");
    wait(300);
    click($("button"));
    type($("input"), "My  ");
    isClean = true;
    events.update(() => {
      set("t", "My");
      events.forget($("input"));
    });
    wait(1000);
    expect(sent.map((act) => [act.action, act.data])).toEqual([["change", { t: "My " }], ["save", { t: "My" }]]);
  });

  it("a mark for a private field comes and goes in one pause: no value goes out", () => {
    page(`<form name="f" lvt-mod:debounce="100"><input name="a"><input type="hidden" name="id" value="1"><button>x</button></form>`);
    type($("input"), "SECRET");
    click($("button"));
    events.update(() => $("input").setAttribute("data-lvt-redact", ""));
    events.update(() => $("input").removeAttribute("data-lvt-redact"));
    events.update(() => set("id", "2"));
    wait(100);
    expect(data()).toEqual([{ a: { redacted: true, field: "a" }, id: "2" }]);
  });

  it.each([
    ["", () => {}],
    [", and the field goes away with the mark", () => (root.innerHTML = "")],
  ])("the save of a field that gets a mark in the pause and loses it%s: no value goes out", (_name, more) => {
    page(`<input name="a" lvt-on:input="set" lvt-mod:debounce="100">`);
    type($("input"), "SECRET");
    events.update(() => $("input").setAttribute("data-lvt-redact", ""));
    events.update(() => {
      $("input").removeAttribute("data-lvt-redact");
      more();
    });
    wait(100);
    expect(data()).toEqual([{ a: { redacted: true, field: "a" } }]);
  });

  it("an error for one act does not stop the others", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    page(`<input name="a" lvt-on:input="a" lvt-mod:debounce="100" data-id="1"><input name="b" lvt-on:input="b" lvt-mod:debounce="100" data-id="1">`, {
      isOther: (field) => {
        if (field === $("[name=a]")) throw new Error("no");
        return true;
      },
    });
    type($("[name=a]"), "x");
    type($("[name=b]"), "y");
    events.update(() => document.querySelectorAll("input").forEach((el) => el.setAttribute("data-id", "2")));
    wait(100);
    expect([data(), error.mock.calls.length]).toEqual([[{ a: "x", id: "1" }, { b: "y", id: "1" }], 1]);
  });

  describe("checkboxes with one name", () => {
    const boxes = `<input type="checkbox" name="r" value="1"><input type="checkbox" name="r" value="2"><input type="checkbox" name="r" value="3">`;
    const all = () => document.querySelectorAll<HTMLInputElement>("[name=r]").forEach((box) => box.click()); // a script ticks all

    it.each([
      ["Change()", boxes, withChange, "change"],
      ["an element around them", `<p lvt-on:change="pick" lvt-mod:debounce="100">${boxes}</p>`, {}, "pick"],
    ])("one save for one list: %s", (_name, html, more, action) => {
      page(html, more);
      all();
      wait(100);
      expect(sent.map((act) => [act.action, act.data])).toEqual([[action, { r: ["1", "2", "3"] }]]);
    });

    it("the lists of two forms, and boxes with an action of their own, stay apart", () => {
      const own = boxes.replace(/name/g, `lvt-on:change="own" lvt-mod:debounce="100" name`);
      page(`<form>${boxes}</form><form>${boxes}</form><p>${own.replace(/"r"/g, `"s"`)}</p>`, withChange);
      all();
      document.querySelectorAll<HTMLInputElement>("[name=s]").forEach((box) => box.click()); // a script ticks all
      wait(100);
      expect(sent.map((act) => act.action)).toEqual(["change", "change", "own", "own", "own"]);
    });

    it("the server ticks another box: the list still has its new id", () => {
      page(`<form lvt-on:input="pick" lvt-mod:debounce="100">${id}${boxes}</form>`);
      click($("[value='1']"));
      events.update(() => {
        set("id", "7");
        $("[value='2']").checked = true;
      });
      wait(100);
      expect(data()).toEqual([{ id: "7", r: ["1", "2"] }]);
    });
  });

  it("a custom element whose `form` is a text", () => {
    page(`<form name="login"><x-input name="pw" type="password"></x-input><x-input name="a"></x-input></form>`, withChange);
    document.querySelectorAll("x-input").forEach((el) => Object.assign(el, { form: "", type: el.getAttribute("type") ?? "text", value: "x" }));
    events.scan(root);
    document.querySelectorAll("x-input").forEach((el) => fire(el, new Event("input", { bubbles: true })));
    wait(300);
    expect(data()).toEqual([{ a: "x" }]);
  });
});

describe("a form in each row, with the id in a hidden field", () => {
  const row = (id: string, v = "0", key = "") =>
    `<li${key}><form name="delete" lvt-mod:debounce="300"><input type="hidden" name="id" value="${id}"><input type="hidden" name="v" value="${v}"><button>Delete</button></form></li>`;
  /** The client writes the next row in this element. */
  const show = (at: number, id: string, v = "0") => {
    const [first, second] = Array.from(root.querySelectorAll("form")[at].querySelectorAll("input"));
    [first.value, second.value] = [id, v];
  };

  it("with a data-key, the row goes away: the act still goes out", () => {
    page(row("1", "0", ` data-key="1"`) + row("2", "0", ` data-key="2"`));
    click($("button"));
    events.update(() => root.firstElementChild!.remove());
    wait(300);
    expect(data()).toEqual([{ id: "1", v: "0" }]);
  });

  it("with a data-key, a click on Delete in the row before and after: both rows go", () => {
    page(row("1", "0", ` data-key="1"`));
    click($("button"));
    events.update(() => (root.innerHTML = row("2", "0", ` data-key="2"`)));
    click($("button"));
    wait(300);
    expect(data().map(({ id }) => id)).toEqual(["1", "2"]);
  });

  it("with a data-key, a card goes to a different column: it is the same record with a new version", () => {
    page(`<div data-key="todo">${row("1", "0", ` data-key="1"`)}</div><div data-key="done"></div>`);
    click($("button"));
    events.update(() => {
      $("[data-key=done]").append($("li"));
      show(0, "1", "5");
    });
    wait(300);
    expect(data()).toEqual([{ id: "1", v: "5" }]);
  });

  it.each([
    ["a new version", () => show(0, "1", "5"), { id: "1", v: "5" }],
    ["a different row, as with the released client", () => show(0, "2"), { id: "2", v: "0" }],
  ])("without a data-key, the act sends what its form shows when it goes: %s", (_name, change, expected) => {
    page(row("1") + row("2"));
    click($("button"));
    events.update(change);
    wait(300);
    expect(data()).toEqual([expected]);
  });

  it("without a data-key, a live number changes between two clicks: one Delete", () => {
    page(`<b>1</b>${row("1")}`);
    click($("button"));
    events.update(() => ($("b").textContent = "2"));
    click($("button"));
    wait(300);
    expect(data()).toEqual([{ id: "1", v: "0" }]);
  });
});

describe("the sixth attack", () => {
  const set = (name: string, value: string) => ($(`[name=${name}]`).value = value);

  it.each(["input", "change"])("an editor without a name: the server writes another field in the pause, and the text of the editor goes: %s", (event) => {
    page(`<form lvt-on:${event}="draft" lvt-mod:debounce="100"><input name="title"><b tabindex="0"></b><input type="hidden" name="body"></form>`);
    type($("[name=title]"), "one ");
    fire($("[name=title]"), new Event("change", { bubbles: true }));
    wait(100);
    set("body", "text");
    fire($("b"), new Event(event, { bubbles: true }));
    events.update(() => {
      set("title", "of Bob");
      events.forget($("[name=title]"));
    });
    wait(100);
    expect(data()[1]).toEqual({ title: "of Bob", body: "text" });
  });

  describe("a new record gets its id in the pause", () => {
    it.each([
      ["in the value of the button", `<form name="save" lvt-mod:debounce="100"><button value="">x</button></form>`, () => click($("button")), () => ($("button").value = "7"), { value: "7" }],
      ["in data-id at a box with a key", `<p lvt-on:keyup="save" lvt-mod:debounce="100" data-id=""><input name="t"></p>`, () => press($("input"), "a"), () => $("p").setAttribute("data-id", "7"), { id: "7" }],
      ["in data-id at a button", `<button lvt-on:click="save" lvt-mod:debounce="100" data-id="" data-star="4">x</button>`, () => click($("button")), () => $("button").setAttribute("data-id", "7"), { id: "7", star: "4" }],
    ])("%s", (_name, html, act, update, expected) => {
      page(html);
      act();
      events.update(update);
      wait(100);
      expect(data()).toEqual([expected]);
    });

    it("the text of the field itself is no such value", () => {
      page(`<input name="t" value="a" lvt-on:keydown="save" lvt-key="Enter" lvt-mod:debounce="100">`);
      set("t", "");
      press($("input"), "Enter");
      set("t", "b"); // of a script
      wait(100);
      expect(data()).toEqual([{ t: "" }]);
    });
  });

  describe("the choice of the user gets its real value in the pause", () => {
    const form = (field: string) => `<form lvt-on:change="save" lvt-mod:debounce="100"><input type="hidden" name="id">${field}</form>`;
    it.each([
      ["a checkbox", `<input type="checkbox" name="tag" value="tmp">`, () => click($("[name=tag]")), () => set("tag", "7"), "7"],
      ["a radio button", `<input type="radio" name="tag" value="tmp"><input type="radio" name="tag" value="2">`, () => click($("[name=tag]")), () => set("tag", "7"), "7"],
      ["an option", `<select name="tag"><option value="1">a<option value="tmp">b</select>`, () => choose($("select"), "tmp"), () => ($<HTMLOptionElement>("option:checked").value = "7"), "7"],
      ["an option, with a new one before it", `<select name="tag"><option value="1">a<option value="tmp">b</select>`, () => choose($("select"), "tmp"), () => {
        $("select").insertAdjacentHTML("afterbegin", `<option value="0">0`);
        $<HTMLOptionElement>("option:checked").value = "7";
      }, "7"],
      ["the list is a new one", `<select name="tag"><option value="1">a<option value="tmp">b</select>`, () => choose($("select"), "tmp"), () => ($("select").innerHTML = `<option value="8">c`), "tmp"],
    ])("%s", (_name, field, act, update, expected) => {
      page(form(field));
      act();
      events.update(update);
      wait(100);
      expect(data().map(({ tag }) => tag)).toEqual([expected]);
    });
  });

  describe("a script adds its value in `formdata`", () => {
    beforeEach(() => {
      const Native = FormData; // jsdom has no event "formdata"
      jest.spyOn(globalThis, "FormData").mockImplementation((form) => {
        const formData = new Native(form);
        form!.dispatchEvent(Object.assign(new Event("formdata", { bubbles: true }), { formData }));
        return formData;
      });
    });
    const form = `<form name="save" lvt-mod:debounce="100"><input type="hidden" name="id" value="1"><input type="hidden" name="ok" value="no"><button>x</button></form>`;
    const listen = (at: EventTarget) =>
      at.addEventListener("formdata", (e) => {
        const { formData } = e as FormDataEvent;
        formData.append("body", "hey");
        formData.set("ok", "yes");
      });

    it("a different record comes in the same form: the act has the text of its own record", () => {
      page(form.replace("<button>", `<input name="title"><div contenteditable>one</div><button>`));
      const [title, editor] = [$("[name=title]"), $("[contenteditable]")];
      $("form").addEventListener("formdata", (e) => (e as FormDataEvent).formData.set("body", editor.textContent!));
      type(title, "mine");
      click($("button"));
      events.update(() => {
        set("id", "2");
        [title.value, editor.textContent] = ["theirs", "two"];
        other.add(title);
      });
      wait(100);
      expect(data()).toEqual([{ id: "1", ok: "no", title: "mine", body: "one" }]);
    });

    it("the mark for a private field goes away together with the row: no value goes out", () => {
      page(`<p><form name="f" lvt-mod:debounce="100"><input name="a"><button>x</button></form></p>`);
      type($("[name=a]"), "SECRET");
      click($("button"));
      events.update(() => $("[name=a]").setAttribute("data-lvt-redact", ""));
      events.update(() => {
        $("[name=a]").removeAttribute("data-lvt-redact");
        root.innerHTML = "";
      });
      wait(100);
      expect(data()).toEqual([{ a: { redacted: true, field: "a" } }]);
    });

    it("the row goes away in the pause: the act has the values of its row, and what the script adds", () => {
      page(`<p data-key="1">${form}</p>`);
      listen($("form"));
      click($("button"));
      events.update(() => (root.innerHTML = ""));
      wait(100);
      expect(data()).toEqual([{ id: "1", ok: "yes", body: "hey" }]);
    });
  });
});

it("a field with its own action: a colleague edits it too and the page keeps the text of the user, one save", () => {
  page(`<input name="t" lvt-on:input="draft" lvt-mod:debounce="300">`);
  type($("input"), "a");
  events.update(() => other.add($("input")));
  type($("input"), "ab");
  wait(300);
  expect(data().map((d) => d.t ?? d.value)).toEqual(["ab"]);
});

describe("the fifth attack", () => {
  it("a link that a script uses as a button: the save has the text of the script", () => {
    page(`<input name="m" lvt-on:input="save" lvt-mod:debounce="100"><a href="/x" onclick="document.querySelector('input').value += ':)'; return false">x</a>`);
    type($("input"), "abc");
    click($("a"));
    wait(100);
    expect(data()).toEqual([{ m: "abc:)" }]);
  });

  describe("a button outside a form with an icon and lvt-form:disable-with", () => {
    const icon = `<svg></svg><b>Pay</b>`;
    const button = (attrs = "") => `<button name="pay" lvt-form:disable-with="Wait" ${attrs}>${icon}</button>`;
    const done = { success: true, errors: {} };

    it("shows the same nodes again after the answer", () => {
      page(button(), waits);
      const part = $("b");
      click($("button"));
      expect($("button").innerHTML).toBe("Wait");
      events.end(sent[0].id, done);
      expect($("button").innerHTML).toBe(icon);
      expect($("b")).toBe(part);
    });

    it("also if the forms already opened, because the connection ended", () => {
      const forms = new FormLifecycleManager();
      root.innerHTML = button();
      events = attachEvents(root, { ...waits, signal: end.signal } as Page, forms);
      click($("button"));
      forms.connectionLost();
      events.end(sent[0].id, "lost");
      expect($("button").innerHTML).toBe(icon);
    });

    it("keeps what the server wrote", () => {
      page(button(), waits);
      click($("button"));
      $("button").innerHTML = "<i>Paid</i>";
      const forms = jest.spyOn(FormLifecycleManager.prototype, "handleResponse").mockImplementation(() => {});
      events.end(sent[0].id, done);
      expect([$("button").innerHTML, forms.mock.calls.length]).toEqual(["<i>Paid</i>", 1]);
    });
  });

  it.each(["attributes", "localName"])("a form with a control named %s", (name) => {
    page("", withChange);
    root.innerHTML = `<form name="save" data-id="5"><select name="${name}"><option>red</select><button>x</button></form>`;
    Object.defineProperty($("form"), name, { value: $("select") }); // the browser does this, and jsdom does not
    events.scan(root);
    click($("button"));
    expect([data(), posted]).toEqual([[{ id: "5", [name]: "red" }], []]);
  });

  it.each([
    ["with a value", "yes", ["yes", false]],
    ["without a value", undefined, [true, false]],
  ])("a custom checkbox %s", (_name, value, expected) => {
    page(`<x-switch name="agree"></x-switch><x-list name="people"></x-list>`, withChange);
    for (const checked of [true, false]) {
      fire(Object.assign($("x-switch"), { value, checked }), new Event("input", { bubbles: true }));
      wait(300);
    }
    fire($("x-list"), new Event("input", { bubbles: true })); // it has no value
    wait(300);
    expect(data()).toEqual(expected.map((agree) => ({ agree })));
  });

  it("a checkbox of the page around the app is not in the list", () => {
    document.body.insertAdjacentHTML("beforeend", `<input type="checkbox" name="opt" value="out" checked>`);
    page(`<input type="checkbox" name="opt" value="a">`, withChange);
    click($("input"));
    wait(0);
    expect(data()).toEqual([{ opt: "a" }]);
  });

  it("Chrome clicks on a link in the keydown of Enter: only the action of the link", () => {
    page(`<div lvt-on:keydown="open" lvt-key="Enter"><a href="#x" lvt-on:click="del">x</a></div>`);
    key($("a"), "keydown", { key: "Enter" });
    fire($("a"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    key($("a"), "keyup", { key: "Enter" });
    wait(0);
    expect(actions()).toEqual(["del"]);
    press($("a"), "b");
    fire($("a"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })); // of a screen reader
    wait(0);
    expect(actions()).toEqual(["del", "del"]);
  });

  it("a click of a screen reader after an Enter on the same link is a new act", () => {
    page(`<div lvt-on:keydown="open" lvt-key="Enter"><a href="#x" lvt-on:click="del">x</a></div>`);
    for (let i = 0; i < 2; i++) {
      if (!i) key($("a"), "keydown", { key: "Enter" });
      fire($("a"), new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      if (!i) key($("a"), "keyup", { key: "Enter" });
      wait(0);
    }
    expect(actions()).toEqual(["del", "del"]);
  });

  it("a script moves a checkbox out of the root, for example into a popup", () => {
    page(`<input type="checkbox" name="opt" value="a">`, withChange);
    const box = $("input");
    document.body.append(box);
    click(box);
    wait(0);
    expect(data()).toEqual([{ opt: "a" }]);
  });

  describe("the name of a password", () => {
    const text = (more = "") => `<input name="answer" type="text" ${more}>`;
    const password = `<input name="answer" type="password">`;
    /** Shows this in place of the password, and the user types. */
    const next = (html: string, scan = true) => {
      $("p").innerHTML = html;
      if (scan) events.scan($("p"));
      type($("p input[type=text]"), "Berlin");
      wait(300);
    };

    it.each([
      ["a new and empty text field: it is the next step", text(), true, 1],
      ["the same with autocomplete=new-password", text(`autocomplete="new-password"`), true, 0],
      ["a field with a text: the page shows the password", text(`value="pw"`), true, 0],
      ["a field of a script that the client did not see", text(), false, 0],
      ["a second field beside a password", text() + password, true, 0],
    ])("%s", (_name, html, scan, count) => {
      page(`<form name="wiz"><p>${password}</p></form>`, withChange);
      type($("p input"), "pw");
      next(html, scan);
      expect(data()).toEqual(count ? [{ answer: "Berlin" }] : []);
    });

    it("a field that was there first gets a password beside it, and then shows it", () => {
      page(`<form name="f">${text(`id="a"`)}<p></p></form>`, withChange);
      $("p").innerHTML = password;
      events.scan($("p"));
      $("p").innerHTML = "";
      type($("#a"), "pw");
      wait(300);
      expect(data()).toEqual([]);
    });

    it.each([
      ["in a new field", () => ($("p").innerHTML = text(`value="pw"`))],
      ["in the first field, which comes back", (first: HTMLInputElement) => ($("p").replaceChildren(first), (first.value = "pw"))],
    ])("an empty text, then a password, then the password as text %s", (_name, show) => {
      page(`<form name="f"><p>${text()}</p></form>`, withChange);
      const first = $("p input");
      $("p").innerHTML = password;
      events.scan($("p"));
      show(first);
      events.scan($("p"));
      type($("p input"), "pw2");
      wait(300);
      expect(data()).toEqual([]);
    });

    it("the same element stays private, also if it is empty", () => {
      page(password, withChange);
      $("input").type = "text";
      events.scan(root);
      type($("input"), "pw");
      wait(300);
      expect(data()).toEqual([]);
    });

    it.each([
      ["outside the app", () => document.body.insertAdjacentHTML("beforeend", `<input name="answer" type="password">`), 1],
      ["in the app", () => root.insertAdjacentHTML("beforeend", password), 0],
    ])("without a form, a password %s", (_name, add, count) => {
      page(`<p>${text()}</p>`, withChange);
      add();
      events.scan(root);
      type($("p input"), "Rome");
      wait(300);
      expect(data().length).toBe(count);
    });
  });

  it("an error after the action went out: the browser does not send the form a second time", () => {
    const forms = new FormLifecycleManager();
    jest.spyOn(forms, "setActiveSubmission").mockImplementation(() => {
      throw new Error("the app gives its own forms");
    });
    window.addEventListener("error", (e) => e.preventDefault(), { signal: end.signal });
    root.innerHTML = `<form name="save"><button>x</button></form>`;
    events = attachEvents(root, { ...waits, signal: end.signal } as Page, forms);
    click($("button"));
    expect([actions(), posted]).toEqual([["save"], []]);
  });
});

describe("duties of the client of before", () => {
  it("the value \"undefined\" of a custom button is no value", () => {
    page(`<button lvt-on:click="a" value="undefined">x</button><form><button name="b" value="undefined">y</button></form>`);
    const [first, second] = Array.from(document.querySelectorAll("button"));
    click(first);
    click(second);
    wait(0);
    expect(data()).toEqual([{}, {}]);
  });

  it("repeat() saves a field one more time, with what it shows then", () => {
    page(`<input name="a">`, withChange);
    type($("input"), "one");
    wait(300);
    $("input").value = "two";
    events.repeat($("input"));
    expect(sent.map((act) => [act.action, act.data, act.automatic])).toEqual([["change", { a: "one" }, true], ["change", { a: "two" }, true]]);
  });

  it("repeat() does not send a field that is private now", () => {
    page(`<input name="a">`, withChange);
    $("input").setAttribute("data-lvt-redact", "a");
    events.repeat($("input"));
    expect(sent).toEqual([]);
  });
});

describe("the sixth attack", () => {
  const done = { success: true, errors: {} };

  it.each([
    ["outside a form", (button: string) => button],
    ["in a form", (button: string) => `<form name="buy">${button}</form>`],
  ])("a button with disable-with %s keeps the text that the server wrote in the meantime", (_name, around) => {
    page(around(`<button name="pay" lvt-form:disable-with="Wait">Pay (1)</button>`), waits);
    click($("button"));
    expect($("button").textContent).toBe("Wait");
    $("button").firstChild!.nodeValue = "Pay (2)";
    events.end(sent[0].id, done);
    expect($("button").textContent).toBe("Pay (2)");
    click($("button"));
    events.end(sent[1].id, done);
    expect($("button").textContent).toBe("Pay (2)");
  });

  describe("Enter in a form that names no action, with an action at its button", () => {
    const button = (attrs = "") => `<button lvt-on:click="add" ${attrs}>x</button>`;

    it.each([
      ["runs the action of the button", `<form><input name="t">${button()}</form>`, ["add"]],
      ["the name of the button names the submit", `<form><input name="t">${button('name="save"')}</form>`, ["save"]],
      ["the name of the form names the submit", `<form name="save"><input name="t">${button()}</form>`, ["save"]],
      ["lvt-on:submit names the submit", `<form lvt-on:submit="save"><input name="t">${button()}</form>`, ["save"]],
      ["the field names the Enter", `<form><input name="t" lvt-on:keydown="find" lvt-key="Enter">${button()}</form>`, ["find"]],
      ["the field names the keyup of the Enter", `<form><input name="t" lvt-on:keyup="find" lvt-key="Enter">${button()}</form>`, ["find"]],
      ["an empty lvt-on:click names nothing", `<form><input name="t"><button lvt-on:click="">x</button></form>`, ["submit"]],
      ["with a Save button the form goes", `<form><input name="t">${button()}<button>Save</button></form>`, ["submit"]],
      ["also with one outside the form", `<form id="f"><input name="t">${button()}</form><button form="f">Save</button>`, ["submit"]],
      ["also with an <input> as this button", `<form><input name="t">${button()}<input type="submit"></form>`, ["submit"]],
      ["a disabled Save button does not count", `<form><input name="t">${button()}<button disabled>Save</button></form>`, ["add"]],
      ["a button that sends nothing does not count", `<form><input name="t">${button()}<button type="button">y</button></form>`, ["add"]],
      ["a second button with an action does not count", `<form><input name="t">${button()}${button('name="save"')}</form>`, ["add"]],
      ["a row around the form gets nothing", `<p lvt-on:click="open"><form><input name="t">${button()}</form></p>`, ["add"]],
    ])("%s", (_name, html, expected) => {
      page(html);
      type($("input"), "milk");
      press($("input"), "Enter");
      wait(0);
      expect([actions(), posted]).toEqual([expected, []]);
    });

    it("a held Enter runs it one time", () => {
      page(`<form><input name="t">${button()}</form>`);
      press($("input"), "Enter", { times: 4 });
      wait(0);
      expect([actions(), posted]).toEqual([["add"], []]);
    });

    it("a question comes one time, and No stops all", () => {
      page(`<form><input name="t">${button('data-confirm="Sure?"')}</form>`);
      press($("input"), "Enter");
      expect([actions(), confirm.mock.calls.length]).toEqual([["add"], 1]);
      answer(false);
      press($("input"), "Enter");
      expect([actions(), posted, confirm.mock.calls.length]).toEqual([["add"], [], 2]);
    });

    it("with method=dialog the dialog also closes, as with the mouse", () => {
      page(`<dialog open><form method="dialog"><input name="t">${button()}</form></dialog>`);
      press($("input"), "Enter");
      const byKey = [actions(), posted];
      [sent, posted] = [[], []];
      click($("button"));
      expect(byKey).toEqual([actions(), posted]);
      expect(actions()).toEqual(["add"]);
    });
  });

  describe("Change() and lvt-ignore", () => {
    it.each([
      ["a field in it", `<div lvt-ignore><p><input name="a"></p></div>`, 0],
      ["the field itself", `<input name="a" lvt-ignore>`, 0],
      ["a field with lvt-ignore-attrs", `<input name="a" lvt-ignore-attrs>`, 1],
      ["a field beside it", `<div lvt-ignore></div><input name="a">`, 1],
    ])("%s", (_name, html, count) => {
      page(html, withChange);
      type($("input"), "x");
      wait(300);
      expect(sent.length).toBe(count);
    });

    it.each([["outside a form", "", ""], ["in a form", "<form>", "</form>"]])("a list %s has no box from it", (_name, before, after) => {
      const box = (value: string) => `<input type="checkbox" name="opt" value="${value}">`;
      page(`${before}${box("a")}${box("b")}<div lvt-ignore><input type="checkbox" name="opt" value="script" checked></div>${after}`, withChange);
      click($("input"));
      wait(0);
      expect(data()).toEqual([{ opt: ["a"] }]);
    });

    it("a script puts the field in it while the save waits", () => {
      page(`<div lvt-ignore></div><input name="a">`, withChange);
      type($("input"), "x");
      $("div[lvt-ignore]").append($("input"));
      wait(300);
      expect(sent).toEqual([]);
    });

    it("the page around the app has it: the app still saves", () => {
      document.body.innerHTML = `<div lvt-ignore><div data-lvt-id="page"></div></div>`;
      root = $("[data-lvt-id]");
      root.setAttribute("lvt-ignore", "");
      page(`<input name="a">`, withChange);
      type($("input"), "x");
      wait(300);
      expect(data()).toEqual([{ a: "x" }]);
    });

    it("a field with the text of a password saves itself, but not with data-lvt-redact", () => {
      const both = (attrs = "") => `<input type="password" name="password"><input name="password_text" ${attrs}>`;
      page(both(), withChange);
      type($("[name=password_text]"), "secret");
      wait(300);
      expect(data()).toEqual([{ password_text: "secret" }]);
      sent = [];
      page(both(`data-lvt-redact="password_text"`), withChange);
      type($("[name=password_text]"), "secret");
      wait(300);
      expect(sent).toEqual([]);
    });

    it("the submit of the form still has the field", () => {
      page(`<form name="save"><div lvt-ignore><input name="a" value="x"></div><button>s</button></form>`, withChange);
      click($("button"));
      expect(data()).toEqual([{ a: "x" }]);
    });
  });

  it("lvt-on:window:click also gets a click on a link that the client opens, and not one that the page stops", () => {
    page(`<i lvt-on:window:click="close"></i><a href="/x" id="a">x</a><a href="/x" id="b">y</a>`);
    $("#b").addEventListener("click", (e) => e.preventDefault());
    const remove = listenLast("click", (e) => isCancelled(e) || e.preventDefault()); // as dom/link-interceptor.ts
    click($("#a"));
    expect(actions()).toEqual(["close"]);
    click($("#b"));
    remove();
    expect(actions()).toEqual(["close"]);
  });

  it("an event that a script sends to the document or the window gives no error", () => {
    const errors: unknown[] = [];
    window.addEventListener("error", (e) => (e.preventDefault(), errors.push(e.error)), { signal: end.signal });
    page(`<form name="save"><input name="a"></form>`, withChange);
    for (const target of [document, window]) {
      for (const name of ["input", "change", "click", "submit", "search", "focusin", "focus", "blur", "pointerdown", "dragstart", "drop", "scroll"]) {
        target.dispatchEvent(new Event(name, { bubbles: true, cancelable: true }));
      }
      for (const name of ["keydown", "keypress", "keyup"]) target.dispatchEvent(new KeyboardEvent(name, { key: "Enter", bubbles: true }));
      target.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      wait(300);
    }
    expect([errors, sent]).toEqual([[], []]);
  });

  it("a text about an attribute gives no listener, and an attribute with a mark in its name does", () => {
    const add = jest.spyOn(document, "addEventListener");
    page(`<p title="lvt-on:wheel">lvt-on:touchmove</p><b lvt-on:sl.hide="hide" lvt-on:window:app.idle="idle"></b>`);
    const types = add.mock.calls.map(([name]) => name);
    expect(types).not.toContain("wheel");
    expect(types).not.toContain("touchmove");
    $("b").dispatchEvent(new CustomEvent("sl.hide", { bubbles: true }));
    window.dispatchEvent(new CustomEvent("app.idle"));
    expect(actions()).toEqual(["hide", "idle"]);
  });
});
