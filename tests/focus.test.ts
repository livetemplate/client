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

  it("goes to the editor that opens in a different row, if the user came from the one that closes", () => {
    const row = (key: string, open: boolean) =>
      `<li data-key="${key}">${open ? `<input id="editor" value="${key}">` : `<button>edit ${key}</button>`}</li>`;
    const open = (which: string) => show(`<ul>${["a", "b", "c"].map((key) => row(key, key === which)).join("")}</ul>`);
    open("a");
    find("#editor").focus();
    find("#editor").setSelectionRange(1, 1);
    find('[data-key="b"] button').focus();
    open("b");
    expect(document.activeElement).toBe(find("#editor"));
    expect(find("#editor").selectionStart).toBe(1);
    find('[data-key="c"] button').focus();
    open(""); // this editor is gone before the next one comes
    open("c");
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

  it("goes back to the field when the update hides the list of suggestions that has it", () => {
    const list = (hidden: string) => show(`<input name="q" value="ber"><ul ${hidden}><li><button>Berlin</button></li></ul>`);
    // Jsdom does not know what is hidden, and Chrome takes the focus away only later.
    const { checkVisibility } = Element.prototype;
    Element.prototype.checkVisibility = function () {
      return !this.closest("[hidden]");
    };
    try {
      list("");
      find("input").focus();
      find("input").setSelectionRange(1, 1);
      find("button").focus();
      list("hidden");
      expect(document.activeElement).toBe(find("input"));
      expect(find("input").selectionStart).toBe(1);
      list("");
      find("button").focus();
      show(`<input name="q" value="ber"><ul class="new"><li><button>Berlin</button></li></ul>`);
      expect(document.activeElement).toBe(find("button"));
    } finally {
      Element.prototype.checkVisibility = checkVisibility;
    }
  });

  it("is not taken from a button that a script focused during the update", () => {
    form("1", "q");
    const button = document.getElementById("outside")!;
    find("input").focus();
    const { giveBack } = client.user.focus;
    client.user.focus.giveBack = function (...args: unknown[]) {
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

  /** Chrome takes the focus away some time after the lock. Jsdom only does it for an open element. */
  const losesFocus = (el: HTMLElement) => {
    const locked = el.closest("[disabled]")!;
    window.addEventListener("blur", () => locked.setAttribute("disabled", ""), { capture: true, once: true });
    locked.removeAttribute("disabled");
    el.blur();
  };

  describe("a button that the server locks during its work", () => {
    const button = (attribute = "") => show(`<button ${attribute}>Save</button><p></p>`);
    const lock = () => {
      button();
      find("button").focus();
      button("disabled");
      losesFocus(find("button"));
      show(`<button disabled>Save</button><p>works</p>`);
      expect(document.activeElement).toBe(document.body);
    };

    it("gets the focus back when it opens", () => {
      lock();
      button();
      expect(document.activeElement).toBe(find("button"));
      find("button").blur(); // now the user leaves it
      show(`<button>Save</button><p>new</p>`);
      expect(document.activeElement).toBe(document.body);
    });

    it("does not get it if the user went to a different element or clicked on the page", () => {
      lock();
      document.getElementById("outside")!.focus();
      document.getElementById("outside")!.blur();
      button();
      expect(document.activeElement).toBe(document.body);
      lock();
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      button();
      expect(document.activeElement).toBe(document.body);
    });
  });

  it("comes back to a field in a fieldset that the server locks while the client locks it too", () => {
    const fieldset = (attribute = "") => show(`<form name="save" lvt-form:preserve><fieldset ${attribute}><input name="q"></fieldset></form>`);
    fieldset();
    find("input").focus();
    const submission = client.formLifecycleManager.setActiveSubmission(find("form"), null, null);
    losesFocus(find("input"));
    fieldset("disabled");
    client.formLifecycleManager.handleResponse({ success: true, errors: {} }, submission);
    expect(document.activeElement).toBe(document.body);
    fieldset();
    expect(document.activeElement).toBe(find("input"));
  });

  it("stays in a text field that the server locks, and the lock comes with the first update after the user left", () => {
    const field = (attributes = "") => show(`<input name="q" value="" ${attributes}>`);
    field();
    find("input").focus();
    field("disabled");
    expect(find("input").disabled).toBe(false);
    field();
    field("readonly");
    find("input").blur();
    // The click on a button that sends the field comes after this, and it must have the text.
    expect([find("input").readOnly, find("input").disabled]).toEqual([false, false]);
    field("readonly");
    expect([find("input").readOnly, find("input").disabled]).toEqual([true, false]);
  });

  it.each(["hidden", "inert"])("stays in a text field that gets %s, and the user can type on", (name) => {
    const field = (attributes = "") => show(`<input name="q" value="" ${attributes}><p></p>`);
    field();
    find("input").focus();
    field(name);
    expect(find("input").hasAttribute(name)).toBe(false);
    find("input").blur();
    field(name);
    expect(find("input").hasAttribute(name)).toBe(true);
  });

  describe("what a script or the user changed on the field that the user is in", () => {
    const KINDS = [
      ["text", '<input name="q"'],
      ["date", '<input type="date" name="q"'],
      ["textarea", '<textarea name="q"'],
      ["select", '<select name="q"'],
    ];
    const field = (start: string, more = "", text = "") => {
      const end = start.startsWith("<input") ? "" : `</${start.slice(1).split(" ")[0]}>`;
      show(`${start} ${more}>${end}<p>${text}</p>`);
    };

    it.each(KINDS)("stays while the server changes something else: %s", (_, start) => {
      field(start, 'class="a"');
      const el = find('[name="q"]');
      el.focus();
      el.style.height = "100px";
      el.setAttribute("aria-expanded", "true");
      field(start, 'class="a"', "a push");
      field(start, 'class="b"', "a push");
      expect([el.style.height, el.getAttribute("aria-expanded"), el.className]).toEqual(["100px", "true", "b"]);
      el.blur();
      field(start, 'class="b"', "the next push");
      expect([el.style.height, el.hasAttribute("aria-expanded")]).toEqual(["", false]);
    });

    it("stays when the user changed it before going there, and a shown password stays readable", () => {
      show(`<input type="password" name="pin"><p></p>`);
      const pin = find("input");
      pin.type = "text";
      pin.focus();
      show(`<input type="password" name="pin"><p>a push</p>`);
      expect(pin.type).toBe("text");
    });

    it("goes when the server changes the same attribute", () => {
      show(`<input name="q" class="a">`);
      find("input").focus();
      find("input").className = "mine";
      show(`<input name="q" class="error">`);
      expect(find("input").className).toBe("error");
    });
  });

  describe("in one of many fields with the same name", () => {
    const list = (keys: string, wrapper = "div") =>
      show([...keys].map((key) => `<${wrapper} data-key="${key}"><input name="q"></${wrapper}>`).join(""));
    const place = () => Array.from(wrapper.querySelectorAll("input")).indexOf(document.activeElement as HTMLInputElement);
    const start = (keys: string, i: number) => {
      list(keys);
      wrapper.querySelectorAll("input")[i].focus();
    };

    it("goes to the new field at the same place", () => {
      start("abc", 1);
      list("aBc");
      expect(place()).toBe(1);
      list("aBc", "p"); // each of them is new
      expect(place()).toBe(1);
    });

    it("goes to none if a different one is at its place", () => {
      start("abc", 1);
      list("acd");
      expect(place()).toBe(-1);
      start("abc", 1);
      list("ac");
      expect(place()).toBe(-1);
    });
  });

  it("goes to a field of a different kind, if it is the only one with the name", () => {
    form("1", "q", "one two");
    find("input").focus();
    show(`<p data-key="2"><textarea name="q">one two</textarea></p>`);
    expect(document.activeElement).toBe(find("textarea"));
  });

  /** As in a browser that takes the focus and the scroll position from an element that moves. */
  const move = (el: HTMLElement) => {
    const keeper = new FocusKeeper();
    keeper.remember(wrapper);
    el.remove();
    el.scrollTop = 0;
    document.getSelection()!.removeAllRanges();
    wrapper.append(el);
    keeper.giveBack();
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

/** The owner decided it: the user goes on in the text field, for example of a chat. An update from a different person never moves the cursor. */
describe("the focus after the user sent a form with a click", () => {
  const FORM = `<form name="chat"><input name="q" value="some text"><input type="checkbox" name="all"><button name="send">Send</button><button type="button">More</button><div tabindex="0">Go</div></form>`;
  const page = (text = "", form = FORM) =>
    show(`${form}<form name="other"><input name="r"><button>Go</button></form><input name="alone"><button id="out" type="button">Out</button><a href="#x">a link</a><label id="label">Alone <input name="more"></label><div id="go" tabindex="0">Go</div><p>${text}</p>`);
  const send = () => find<HTMLButtonElement>("[name=send]");
  const press = (el: Element) => el.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  const sendForm = (n = 1, name = "chat") => client.user.saveStarts({ n, automatic: false }, {}, { element: find(`[name=${name}]`), event: "submit" });
  /** The user types, clicks on a button, and its action has the number `n`. */
  const click = (n: number, button = send(), event = button.type === "submit" ? "submit" : "click") => {
    if (event !== "script") {
      button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      button.focus();
    }
    client.user.saveStarts({ n, automatic: false }, {}, event === "click" ? { element: button, event } : { element: find("[name=chat]"), event: "submit" });
  };
  const answer = (n: number, result = "accepted") => {
    client.sentNow = { cause: { from: { n, automatic: false }, ended: [] } };
    page(`answer ${n}`);
    client.user.saveEnds({ n, result });
  };
  const type = (name = "q") => {
    find(`[name=${name}]`).focus();
    if (name === "q") find("[name=q]").setSelectionRange(5, 9);
  };

  beforeEach(() => {
    page();
    type();
  });

  it.each(["accepted", "refused"])("goes back to the field of this form with an %s answer, and the marked text stays", (result) => {
    click(1);
    answer(1, result);
    const field = find("[name=q]");
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 9]);
    send().focus(); // it does so one time
    page("a push");
    client.user.focus.unlocked();
    expect(document.activeElement).toBe(send());
  });

  it("goes back with the push of a different person that comes before the answer, as before", () => {
    click(1);
    page("a push");
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it("goes back when the client opens the form", () => {
    page("", FORM.replace('name="q"', 'name="q" disabled'));
    click(1);
    page("an answer", FORM.replace('name="q"', 'name="q" disabled'));
    expect(document.activeElement).toBe(send());
    find("[name=q]").disabled = false;
    client.user.focus.unlocked();
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it("goes back if the lock took the focus from the button, or if the browser gave it none", () => {
    click(1);
    send().blur();
    answer(1);
    expect(document.activeElement).toBe(find("[name=q]"));
    find("[name=q]").blur();
    send().dispatchEvent(new Event("pointerdown", { bubbles: true })); // Safari
    client.user.saveStarts({ n: 2, automatic: false }, {}, { element: send().form, event: "submit" });
    answer(2);
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it("stays on the button if nothing changed on the page since the click", () => {
    click(1);
    client.user.saveEnds({ n: 1, result: "refused" });
    client.user.focus.unlocked();
    expect(document.activeElement).toBe(send());
    click(2); // the message of a chat can come before the answer
    page("a push");
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it.each<[string, () => void]>([
    ["a script sends the form from an element that is no button", () => click(1, find<HTMLButtonElement>("div"), "div")],
    ["a script sends it and nothing has the focus", () => { find("[name=q]").blur(); click(1, undefined, "script"); }],
    ["the focus is on an element around the form", () => {
      Object.assign(wrapper, { tabIndex: -1 }).focus();
      click(1, undefined, "script");
    }],
    ["a second click on the button sends nothing new", () => {
      click(1);
      send().dispatchEvent(new Event("pointerdown", { bubbles: true }));
      click(2);
      client.user.saveEnds({ n: 1, result: "accepted" });
      client.user.saveEnds({ n: 2, result: "refused" });
    }],
    ["a script sends something else in between", () => {
      click(1);
      client.user.saveStarts({ n: 2, automatic: false }, {});
    }],
    ["the connection stops in between", () => {
      click(1);
      client.user.saveEnds({ n: 1, result: "lost" });
    }],
  ])("goes back if %s", (_, act) => {
    act();
    page("the change");
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it.each(["[name=all]", "[name=alone]", "#label"])("stays on %s if the press on it takes the user out of a field, whose change sends the form", (css) => {
    find("#out").focus();
    type();
    press(find(css));
    find("[name=q]").blur();
    sendForm();
    const el = css === "#label" ? find("[name=more]") : find(css);
    el.focus();
    page("the change");
    expect(document.activeElement).toBe(el);
    find("a").focus(); // a script moves it, and the memory is empty
    page("a push");
    expect(document.activeElement).toBe(find("a"));
  });

  it("goes back to the field that sent the form with its change, if the user pressed no other field", () => {
    page("", FORM.replace('type="checkbox"', 'type="text"'));
    type("all");
    type();
    press(find("p"));
    // In Chrome, the change comes when nothing has the focus, and before the blur.
    const active = jest.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
    sendForm();
    active.mockRestore();
    find("[name=q]").blur();
    page("the change", FORM.replace('type="checkbox"', 'type="text"'));
    expect(document.activeElement).toBe(find("[name=q]"));
    expect(find("[name=q]").selectionStart).toBe(5);
  });

  it("stays on the element to which the user went with Tab, also if the form goes out some time later", () => {
    for (const isLater of [false, true]) {
      type();
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      if (!isLater) sendForm();
      find("a").focus();
      if (isLater) sendForm();
      page(`the change ${isLater}`);
      expect(document.activeElement).toBe(find("a"));
    }
  });

  it("goes back also from a control outside of the form, whatever it is", () => {
    for (const css of ["#out", "a", "#go"]) {
      type();
      press(find(css));
      find(css).focus();
      sendForm();
      page(`the change ${css}`);
      expect(document.activeElement).toBe(find("[name=q]"));
    }
  });

  it("goes back also if a script sends a different form after it, or if the user typed in the field and a script took the focus", () => {
    click(1);
    sendForm(2, "other");
    page("the change");
    expect(document.activeElement).toBe(find("[name=q]"));
    press(find("[name=q]"));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
    find("[name=q]").blur();
    sendForm(3);
    page("the next change");
    expect(document.activeElement).toBe(find("[name=q]"));
    sendForm(4);
    find("[name=q]").blur(); // also if the script does it after the form went out
    page("the last change");
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it("stays on a button that sends no form after the change of the field sent one", () => {
    type();
    press(find("#out"));
    find("[name=q]").blur();
    sendForm();
    find("#out").focus();
    client.user.saveStarts({ n: 2, automatic: false }, {}, { element: find("#out"), event: "click" });
    page("the change");
    expect(document.activeElement).toBe(find("#out"));
  });

  it("stays where a script puts it: on a link that it clicks, or in a different field", () => {
    for (const css of ["a", "[name=r]"]) {
      click(1);
      find(css).focus();
      if (css === "a") find(css).click();
      page(`the change ${css}`);
      expect(document.activeElement).toBe(find(css));
    }
  });

  it("goes back to the checkbox that sent the form, after the form was locked", () => {
    type();
    find("[name=all]").focus();
    find("[name=all]").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    sendForm();
    find("[name=chat]").toggleAttribute("inert");
    find("[name=all]").blur();
    client.user.focus.changed();
    find("[name=chat]").toggleAttribute("inert");
    client.user.focus.unlocked();
    expect(document.activeElement).toBe(find("[name=all]"));
  });

  it("goes to the first one if two new elements have autofocus", () => {
    click(1, find<HTMLButtonElement>("#out"));
    show(`<button id="out" type="button">Out</button><p><input name="title" autofocus></p><p><input name="text" autofocus></p>`);
    expect(document.activeElement).toBe(find("[name=title]"));
  });

  it("goes back also if a script clicks such a button after it, for example for a shortcut", () => {
    click(1);
    client.user.saveStarts({ n: 2, automatic: false }, {}, { element: find("#out"), event: "click" });
    page("the change");
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it("the page gets the update also if the new element with autofocus cannot take the focus yet", () => {
    if (!customElements.get("x-late")) {
      customElements.define("x-late", class extends HTMLElement {
        focus() {
          throw new Error("no field yet");
        }
      });
    }
    click(1, find<HTMLButtonElement>("#out"));
    show(`<button id="out" type="button">Out</button><x-late autofocus></x-late>`);
    expect(document.activeElement).toBe(find("#out"));
  });

  describe("a new element with autofocus that draws its field later", () => {
    let tries = 0;
    /** Where the element is in the window. */
    let top = 0;
    /** How long the element takes to draw. */
    let slow = 0;
    beforeAll(() => {
      customElements.define("x-later", class extends HTMLElement {
        connectedCallback() {
          setTimeout(() => this.append(document.createElement("input")), slow);
        }
        getBoundingClientRect() {
          return { top } as DOMRect;
        }
        focus() {
          tries++;
          const field = this.querySelector("input");
          if (!field) throw new Error("no field yet");
          field.focus();
        }
      });
    });
    const later = () => new Promise((done) => setTimeout(done, 5));
    const open = () => {
      tries = 0;
      top = slow = 0;
      click(1, find<HTMLButtonElement>("#out"));
      show(`<button id="out" type="button">Out</button><button id="two" type="button">Two</button><x-later tabindex="0" autofocus></x-later>`);
    };

    it("gets the focus when it drew", async () => {
      open();
      expect(document.activeElement).toBe(find("#out"));
      await later();
      expect(document.activeElement).toBe(find("x-later input"));
      expect(tries).toBe(2);
    });

    it("has no goal any more after one more try", async () => {
      tries = 0;
      click(1, find<HTMLButtonElement>("#out"));
      slow = 20;
      const page = `<button id="out" type="button">Out</button><x-later tabindex="0" autofocus></x-later>`;
      show(page);
      await later();
      expect(tries).toBe(2);
      await new Promise((done) => setTimeout(done, 30));
      show(`${page}<p>news</p>`);
      expect(document.activeElement).toBe(find("#out"));
      expect(tries).toBe(2);
    });

    it.each([
      ["the page scrolled", () => (top = -100)],
      ["the user pressed something else", () => press(find("#two"))],
      ["the user typed", () => find("#out").dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))],
    ])("does not get it if %s", async (_, act) => {
      open();
      act();
      await later();
      expect(tries).toBe(1);
    });
  });

  it.each([
    ["an iframe", "<iframe></iframe>", "iframe"],
    ["an element that a script focused", `<p id="note" tabindex="-1">Saved</p>`, "#note"],
  ])("stays on %s if an element with autofocus comes", (_, html, selector) => {
    click(1, find<HTMLButtonElement>("#out"));
    const page = `<button id="out" type="button">Out</button>${html}`;
    show(page);
    find(selector).focus();
    client.user.focus.sends(null, [find("#out")], () => []);
    show(`${page}<input name="title" autofocus>`);
    expect(document.activeElement).toBe(find(selector));
  });

  it("goes to a new element with autofocus if a script focuses and clicks the button, as a screen reader does", () => {
    show(`<form name="step"><input name="mail"><button id="go">Next</button></form>`);
    press(find("[name=mail]"));
    find("[name=mail]").focus();
    find("[name=mail]").dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    find("#go").focus();
    client.user.focus.sends(find<HTMLFormElement>("form"), [find("form"), find("#go")], () => []);
    show(`<form name="step"><input name="two" autofocus><button id="go">Next</button></form>`);
    expect(document.activeElement).toBe(find("[name=two]"));
  });

  it("goes to a new element with autofocus if a closed dialog gave the focus back to its button", () => {
    const opener = `<button id="open" type="button"><b>Open</b></button>`;
    show(`${opener}<form name="step"><button id="go">Next</button></form>`);
    press(find("#open b"));
    press(find("#go"));
    client.user.focus.sends(find<HTMLFormElement>("form"), [find("form"), find("#go")], () => []);
    find("#open").focus();
    show(`${opener}<form name="step"><input name="two" autofocus></form>`);
    expect(document.activeElement).toBe(find("[name=two]"));
  });

  // A walk up with the member of the form has no end, because the field gives the form again.
  it("does not read a member of the form that a control with the name parentNode hides", () => {
    show(`<form name="step"><input name="parentNode"></form>`);
    let reads = 0;
    Object.defineProperty(find("form"), "parentNode", { get: () => (++reads > 9 ? document.body : find("input")) });
    press(find("input"));
    expect(reads).toBe(0);
  });

  it("goes to a new element with autofocus after a button that sends no form", () => {
    click(1, find<HTMLButtonElement>("#out"));
    show(`<button id="out" type="button">Out</button><input name="title" autofocus>`);
    expect(document.activeElement).toBe(find("[name=title]"));
  });

  it("goes back to the field of the form with the same name, if the form is a new element and others have such a field", () => {
    const row = (n: number) => `<form name="answer" data-key="r${n}"><input name="q"></form>`;
    const comment = (n: number, rows: string) => show(`${rows}<form name="comment" data-key="c${n}"><input name="q"><button>Add</button></form>`);
    comment(1, row(1));
    find("[name=comment] input").focus();
    press(find("[name=comment] button"));
    find("[name=comment] button").focus();
    sendForm(1, "comment");
    comment(2, row(1) + row(2));
    expect(document.activeElement).toBe(find("[name=comment] input"));
  });

  it("stays in a custom element with a field in its shadow root, which sends the form", () => {
    if (!customElements.get("x-field")) {
      customElements.define("x-field", class extends HTMLElement {
        constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<input>"; }
        focus() { this.shadowRoot!.querySelector("input")!.focus(); }
      });
    }
    page("", FORM.replace("</form>", "<x-field></x-field></form>"));
    type();
    press(find("x-field"));
    find("x-field").focus();
    expect(document.activeElement).toBe(find("x-field"));
    click(1, undefined, "script");
    page("the change", FORM.replace("</form>", "<x-field></x-field></form>"));
    expect(document.activeElement).toBe(find("x-field"));
  });

  /** An app such as lvtpb stores the text, answers with the same page, and pushes the change. */
  describe("if the change comes after the answer", () => {
    const sendsOne = (result = "accepted") => {
      click(1);
      client.user.saveEnds({ n: 1, result });
      client.user.focus.unlocked();
      expect(document.activeElement).toBe(send());
    };
    const key = (name: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

    it("goes back with the change, one time", () => {
      sendsOne();
      page("the new row");
      expect(document.activeElement).toBe(find("[name=q]"));
      send().focus();
      page("a push");
      expect(document.activeElement).toBe(send());
    });

    it("goes to the new element with autofocus", () => {
      sendsOne();
      show(`<form name="chat"><input name="code" data-key="2" autofocus><button name="send">Send</button></form>`);
      expect(document.activeElement).toBe(find("[name=code]"));
    });

    it("leaves a letter to the page, for example to a shortcut, and still goes back with the change", () => {
      sendsOne();
      key("Shift");
      key("j");
      expect(document.activeElement).toBe(send());
      page("the new row");
      expect(document.activeElement).toBe(find("[name=q]"));
    });

    it("goes to the next step also if a push came first, or a page without any field", () => {
      const FIRST = `<form name="chat"><input name="q" value="some text"><button name="send">Send</button></form>`;
      const NEXT = `<form name="chat"><input name="code" data-key="2" autofocus><button name="send">Send</button></form>`;
      for (const between of [FIRST + "<p>a push</p>", "<p>One moment</p>"]) {
        show(FIRST);
        type();
        sendsOne();
        show(between);
        show(NEXT);
        expect(document.activeElement).toBe(find("[name=code]"));
        show("<p></p>");
      }
    });

    it("stays where a script put it after the focus came back", () => {
      sendsOne();
      page("the new row");
      find("[name=q]").blur();
      page("a push");
      expect(document.activeElement).toBe(document.body);
    });

    it.each<[string, () => void, () => Element | null]>([
      ["went to a link", () => { key("Tab"); find("a").focus(); }, () => find("a")],
      ["clicked on the page", () => { send().blur(); document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); }, () => document.body],
      ["scrolls with a key", () => key("PageDown"), () => send()],
      ["presses the space bar", () => key(" "), () => send()],
    ])("stays where it is if the user %s since then", (_, act, where) => {
      sendsOne();
      act();
      page("a push");
      expect(document.activeElement).toBe(where());
    });
  });

  describe("goes to the element with autofocus of the next step", () => {
    const LAST = `<button name="send">Send</button></form>`;
    /** The form is locked until the answer is in the page. */
    const next = (html: string) => {
      click(1);
      wrapper.setAttribute("inert", ""); // jsdom takes the focus from no locked button
      send().blur();
      wrapper.removeAttribute("inert");
      show(html);
      client.user.saveEnds({ n: 1, result: "accepted" });
      wrapper.querySelectorAll<HTMLInputElement>(":disabled").forEach((el) => (el.disabled = false));
      client.user.focus.unlocked();
    };

    it.each([
      ["in the form", `<form name="chat"><input name="code" data-key="2" autofocus>${LAST}`],
      ["outside the form", `<form name="chat">${LAST}<section><input name="code" autofocus></section>`],
      ["in a dialog, and the form is gone", `<dialog open><textarea name="code" autofocus></textarea></dialog>`],
    ])("%s", (_, html) => {
      next(html);
      expect(document.activeElement).toBe(find("[name=code]"));
    });

    it("also if the form locks it", () => {
      next(`<form name="chat"><input name="code" data-key="2" autofocus disabled>${LAST}`);
      expect(document.activeElement).toBe(find("[name=code]"));
    });

    it("also if no lock took the focus from the button, or if the form had no field", () => {
      click(1);
      show(`<form name="chat"><input name="code" data-key="2" autofocus>${LAST}`);
      expect(document.activeElement).toBe(find("[name=code]"));
      show(`<form name="chat">${LAST}`);
      click(2);
      show(`<form name="chat"><input name="code" data-key="3" autofocus>${LAST}`);
      expect(document.activeElement).toBe(find("[name=code]"));
    });

    it.each(["disabled", "hidden"])("also if the field of the user is still there, but it is %s now", (lock) => {
      const { checkVisibility } = Element.prototype;
      Element.prototype.checkVisibility = function () {
        return !this.closest("[hidden]");
      };
      click(1);
      show(`<form name="chat"><input name="q" value="some text" ${lock}><input name="code" autofocus>${LAST}`);
      Element.prototype.checkVisibility = checkVisibility;
      expect(document.activeElement).toBe(find("[name=code]"));
    });

    it("but not if the field of the user is still there", () => {
      next(`<form name="chat"><input name="q" value="some text"><input name="code" autofocus>${LAST}`);
      expect(document.activeElement).toBe(find("[name=q]"));
    });

    it("and not if the user went on to something else, or sent nothing", () => {
      click(1);
      press(find("a"));
      find("a").focus();
      show(`<form name="chat"><input name="code" data-key="2" autofocus>${LAST}<a href="#x">a link</a>`);
      expect(document.activeElement).not.toBe(find("[name=code]"));
      press(send());
      send().focus();
      show(`<form name="chat"><input name="code" data-key="3" autofocus>${LAST}`);
      expect(document.activeElement).toBe(send());
    });
  });

  it("goes to the new field if the answer makes the form again", () => {
    click(1);
    const old = find("[name=q]");
    client.sentNow = { cause: { from: { n: 1, automatic: false }, ended: [] } };
    page("", FORM.replace('name="q"', 'name="q" data-key="new"'));
    client.user.saveEnds({ n: 1, result: "accepted" });
    expect(find("[name=q]")).not.toBe(old);
    expect(document.activeElement).toBe(find("[name=q]"));
  });

  it.each<[string, () => void, () => Element | null]>([
    ["went to a link", () => { press(find("a")); find("a").focus(); }, () => find("a")],
    ["clicked on the page", () => { send().blur(); document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); }, () => document.body],
  ])("stays where it is if the user %s", (_, act, where) => {
    click(1);
    act();
    answer(1);
    expect(document.activeElement).toBe(where());
  });

  it.each<[string, string, () => void, () => Element | null]>([
    ["the last field is in a different form", "r", () => click(1), () => send()],
    ["the last field is in no form", "alone", () => click(1), () => send()],
    ["the button sends no form", "q", () => click(1, find<HTMLButtonElement>("[type=button]")), () => find("[type=button]")],
    ["a script or a key sent the form from a checkbox", "all", () => client.user.saveStarts({ n: 1, automatic: false }, {}, { element: send().form, event: "submit" }), () => find("[name=all]")],
  ])("stays where it is if %s", (_, field, act, where) => {
    type(field);
    act();
    answer(1);
    expect(document.activeElement).toBe(where());
  });
});
