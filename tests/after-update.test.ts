import { focusFirstError, pushEvents, scrollToAdded } from "../dom/after-update";

const byId = (id: string) => document.getElementById(id)!;
let warnings: jest.SpyInstance;
beforeEach(() => {
  warnings = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warnings.mockRestore();
  document.body.innerHTML = "";
});

/** Chrome gives a form a property for each named control. jsdom does not. */
const addControl = (form: string, name: string) => {
  const control = document.createElement("input");
  control.name = name;
  byId(form).append(control);
  Object.defineProperty(byId(form), name, { value: control });
};

describe("pushEvents", () => {
  const heard: string[] = [];
  const hear = (...names: string[]) => {
    heard.length = 0;
    for (const name of names) {
      document.addEventListener(
        name,
        (e) => heard.push(`${name} ${(e.target as Element).id} ${JSON.stringify((e as CustomEvent).detail)}`),
        { once: true }
      );
    }
  };
  beforeEach(() => {
    document.body.innerHTML = `<div id="sales"></div>`;
  });

  it("gives an event and its data to the element", () => {
    hear("points", "row-added");
    pushEvents([{ to: "sales", event: "points", data: { n: 2 } }, { to: "sales", event: "row-added" }]);
    expect(heard).toEqual([`points sales {"n":2}`, "row-added sales null"]);
    expect(warnings).not.toHaveBeenCalled();
  });

  it("warns one time if there is no element, and sends the next event", () => {
    hear("points");
    pushEvents([{ to: "gone", event: "points" }, { to: "sales", event: "points" }]);
    expect(heard).toEqual(["points sales null"]);
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it("reaches a form with a control named dispatchEvent, and the element after it", () => {
    document.body.innerHTML = `<form id="form"></form><div id="sales"></div>`;
    addControl("form", "dispatchEvent");
    hear("points", "paid");
    pushEvents([{ to: "form", event: "points" }, { to: "sales", event: "paid" }]);
    expect(heard).toEqual(["points form null", "paid sales null"]);
  });

  it.each([
    ...["click", "submit", "input", "change", "keydown", "focus", "toggle", "close", "error", "load"],
    ...["focusin", "focusout", "compositionstart", "compositionend", "touchstart"],
    ...["popstate", "pageshow", "online", "visibilitychange"], // of the window and the document
    ...["noteAdded", "lvt:updated", "note added", "note\tadded", ""],
  ])("refuses %j with one warning", (name) => {
    hear(name);
    pushEvents([{ to: "sales", event: name }]);
    expect(heard).toEqual([]);
    expect(warnings).toHaveBeenCalledTimes(1);
  });
});

describe("scrollToAdded", () => {
  const scrolled: { id: string; options: unknown }[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    // jsdom has no layout. That "nearest" leaves a visible row alone, only a browser shows.
    Element.prototype.scrollIntoView = function (this: Element, options) {
      scrolled.push({ id: this.id, options });
    };
  });
  afterEach(() => {
    delete (Element.prototype as any).scrollIntoView;
  });

  const list = (attribute: string) => {
    document.body.innerHTML = `<div ${attribute}><ul><li id="a"></li><li id="b"></li><li id="c"></li></ul></div>`;
  };
  const rows = (...ids: string[]) => ids.map(byId);
  const nearest = { block: "nearest", inline: "nearest" };

  it("scrolls to the first new row", () => {
    list(`lvt-fx:scroll:on:add-note:success="added"`);
    scrollToAdded(rows("b", "c"), "addNote");
    expect(scrolled).toEqual([{ id: "b", options: { ...nearest, behavior: "auto" } }]);
  });

  it("takes the behavior of the list", () => {
    list(`lvt-fx:scroll:on:add:success="added" style="--lvt-scroll-behavior: smooth"`);
    scrollToAdded(rows("c"), "add");
    expect(scrolled).toEqual([{ id: "c", options: { ...nearest, behavior: "smooth" } }]);
  });

  it("reads a form with a control named attributes", () => {
    document.body.innerHTML =
      `<form lvt-fx:scroll:on:add:success="added"><input name="attributes"><input name="getAttribute"><p id="a"></p></form>`;
    scrollToAdded(rows("a"), "add");
    expect(scrolled).toHaveLength(1);
  });

  it("scrolls to a form with a control named scrollIntoView", () => {
    document.body.innerHTML = `<div lvt-fx:scroll:on:add:success="added"><form id="row"></form></div>`;
    addControl("row", "scrollIntoView");
    scrollToAdded(rows("row"), "add");
    expect(scrolled.map(({ id }) => id)).toEqual(["row"]);
  });

  it("does nothing without a new row", () => {
    list(`lvt-fx:scroll:on:add:success="added"`);
    scrollToAdded([], "add");
    expect(scrolled).toEqual([]);
  });

  it.each([
    `lvt-fx:scroll:on:delete:success="added"`,
    `lvt-fx:scroll:on:add:success="bottom"`,
    `lvt-fx:scroll:on:add:error="added"`,
    `lvt-fx:scroll="added"`,
  ])("does nothing for %s", (attribute) => {
    list(attribute);
    scrollToAdded(rows("b"), "add");
    expect(scrolled).toEqual([]);
  });

  it("scrolls each list one time", () => {
    const scroll = `lvt-fx:scroll:on:add:success="added"`;
    document.body.innerHTML =
      `<ul ${scroll}><li id="a"></li><li id="b"><ol ${scroll}><li id="b1"></li><li id="b2"></li></ol></li></ul>` +
      `<ul ${scroll}><li id="c"></li></ul>`;
    scrollToAdded(rows("b", "b1", "b2", "c"), "add");
    expect(scrolled.map(({ id }) => id)).toEqual(["b", "b1", "c"]);
  });
});

describe("focusFirstError", () => {
  const form = () => document.querySelector("form")!;
  const page = (fields: string) => {
    document.body.innerHTML = `<form>${fields}<button id="send">Send</button></form><input id="other">`;
    byId("send").focus();
  };
  const errorIn = (...names: string[]) => Object.fromEntries(names.map((name) => [name, "is wrong"]));
  const move = (names: string[], sent = {}) => {
    focusFirstError({ form: form(), focus: byId("send"), edited: false, ...sent }, errorIn(...names));
    return document.activeElement!.id;
  };

  it("takes the first wrong field of the page", () => {
    page(`<input id="name" name="name"><input id="email" name="email"><textarea id="note" name="note"></textarea>`);
    expect(move(["note", "email"])).toBe("email");
  });

  it("skips a field that cannot get the cursor", () => {
    page(`<input type="hidden" name="a"><input name="b" disabled><input id="c" name="c">`);
    expect(move(["a", "b", "c"])).toBe("c");
  });

  it("stays if no field fits", () => {
    page(`<input type="hidden" name="a"><input id="toString" name="toString">`);
    expect(move(["a", "_general"])).toBe("send");
    expect(move([])).toBe("send");
  });

  it("goes to the chosen button of a group", () => {
    page(`<input type="radio" name="plan" id="s"><input type="radio" name="plan" id="m" checked>`);
    expect(move(["plan"])).toBe("m");
  });

  it("goes to the first button of a group that can get the cursor, if the chosen one cannot", () => {
    page(`<input type="radio" name="plan" id="s" disabled><input type="radio" name="plan" id="m">` +
      `<input type="radio" name="plan" id="l" checked disabled><input id="zip" name="zip">`);
    expect(move(["plan", "zip"])).toBe("m");
  });

  it("moves if nothing has the focus, for example because the button went away", () => {
    page(`<input id="email" name="email">`);
    const focus = byId("send");
    focus.remove();
    expect(move(["email"], { focus })).toBe("email");
  });

  it("stays if the user works in a different place now", () => {
    page(`<input id="email" name="email"><input id="zip" name="zip">`);
    byId("zip").focus();
    expect(move(["email"])).toBe("zip");
    byId("other").focus();
    expect(move(["email"])).toBe("other");
  });

  it("stays if the user typed in the field from which the form was sent", () => {
    page(`<input id="email" name="email"><input id="zip" name="zip">`);
    byId("zip").focus();
    expect(move(["email"], { focus: byId("zip"), edited: true })).toBe("zip");
    expect(move(["email"], { focus: byId("zip") })).toBe("email");
  });

  it("finds the fields of a form with a control named elements", () => {
    page(`<input name="elements"><input id="email" name="email">`);
    expect(move(["email"])).toBe("email");
  });
});
