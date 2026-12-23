/**
 * Typed values survive an insert.
 *
 * When a re-render inserts an element in the middle of a form, morphdom
 * pairs unkeyed siblings by position, so the fields after the insert were
 * rebuilt or morphed into another field and took the server's value. A
 * named control now pairs by a key built from its name, when that key is
 * unique, so the live field moves into place with what the user typed.
 */

import { LiveTemplateClient } from "../livetemplate-client";
import { controlKey, countControlKeys } from "../utils/control-key";

const fields = ["legal_name", "street", "city", "email", "phone"];

function field(name: string): HTMLInputElement {
  return document.querySelector(`[name="${name}"]`) as HTMLInputElement;
}

describe("typed values survive an insert", () => {
  let client: LiveTemplateClient;
  let wrapper: HTMLElement;

  beforeEach(() => {
    client = new LiveTemplateClient();
    document.body.replaceChildren();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-control-key");
    document.body.appendChild(wrapper);
  });

  function label(name: string, attrs = ""): string {
    return `<label>${name}<input name="${name}"${attrs}></label>\n`;
  }

  function type() {
    for (const f of fields) field(f).value = `typed-${f}`;
  }

  function expectTyped(names = fields) {
    for (const f of names) {
      expect(field(f)?.value).toBe(`typed-${f}`);
    }
  }

  it("keeps the fields after a warning and a checkbox inserted mid-form", () => {
    client.updateDOM(wrapper, {
      s: [
        `<form>\n${label("legal_name")}${label("street")}${label("city")}`,
        `${label("email")}${label("phone")}<button name="save">Save</button></form>`,
      ],
      0: "",
    });
    type();
    client.updateDOM(wrapper, {
      0: {
        s: [`<p class="warn">Not found</p><label><input type="checkbox" name="keep" value="true"> Keep</label>\n`],
      },
    });
    expectTyped();
    expect((field("keep") as HTMLInputElement).checked).toBe(false);
    expect(wrapper.querySelectorAll('[name="email"]').length).toBe(1);
  });

  it("keeps them after a label-only insert, the same-tag path", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n${label("legal_name")}${label("street")}`, `${label("email")}${label("phone")}</form>`],
      0: "",
    });
    for (const f of ["legal_name", "street", "email", "phone"]) field(f).value = `typed-${f}`;
    client.updateDOM(wrapper, { 0: { s: [label("extra")] } });
    expectTyped(["legal_name", "street", "email", "phone"]);
    expect(field("extra").value).toBe("");
  });

  it("keeps them in a div wrapper layout", () => {
    const div = (n: string) => `<div class="field"><span>${n}</span><input name="${n}"></div>\n`;
    client.updateDOM(wrapper, {
      s: [`<form>\n${div("legal_name")}${div("street")}${div("city")}`, `${div("email")}${div("phone")}</form>`],
      0: "",
    });
    type();
    client.updateDOM(wrapper, { 0: { s: [`<div class="note">Check this</div>\n`] } });
    expectTyped();
  });

  it("keeps a field's text when the server only marks it with an error", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n<label><input name="street"`, `></label>\n<label><textarea name="note"`, `></textarea></label></form>`],
      0: "",
      1: "",
    });
    field("street").value = "typed-street";
    (document.querySelector('[name="note"]') as HTMLTextAreaElement).value = "typed-note";
    client.updateDOM(wrapper, { 0: ` aria-invalid="true" class="err"`, 1: ` aria-invalid="true"` });
    expect(field("street").getAttribute("aria-invalid")).toBe("true");
    expect(field("street").value).toBe("typed-street");
    expect((document.querySelector('[name="note"]') as HTMLTextAreaElement).value).toBe("typed-note");
  });

  it("keeps a radio choice and checkbox states after an insert before their group", () => {
    const radio = (v: string) => `<label><input type="radio" name="size" value="${v}"> ${v}</label>\n`;
    const box = (v: string) => `<label><input type="checkbox" name="tags" value="${v}"> ${v}</label>\n`;
    client.updateDOM(wrapper, {
      s: [`<form>\n`, `${radio("s")}${radio("m")}${box("a")}${box("b")}</form>`],
      0: "",
    });
    (document.querySelector('[name="size"][value="m"]') as HTMLInputElement).checked = true;
    (document.querySelector('[name="tags"][value="b"]') as HTMLInputElement).checked = true;
    client.updateDOM(wrapper, { 0: { s: [`<p>Pick again</p>${box("new")}`] } });
    const checked = (sel: string) => (document.querySelector(sel) as HTMLInputElement).checked;
    expect(checked('[name="size"][value="s"]')).toBe(false);
    expect(checked('[name="size"][value="m"]')).toBe(true);
    expect(checked('[name="tags"][value="a"]')).toBe(false);
    expect(checked('[name="tags"][value="b"]')).toBe(true);
    expect(checked('[name="tags"][value="new"]')).toBe(false);
  });

  it("keeps focus and caret on the focused field after the insert", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n${label("street")}`, `${label("email")}${label("phone")}</form>`],
      0: "",
    });
    (client as any).focusManager.attach(wrapper);
    field("street").value = "typed-street";
    field("email").value = "typed-email";
    field("email").focus();
    field("email").setSelectionRange(2, 4);
    client.updateDOM(wrapper, { 0: { s: [`<p>warn</p><label><input type="checkbox" name="keep"></label>\n`] } });
    expect(document.activeElement).toBe(field("email"));
    expect(field("email").value).toBe("typed-email");
    expect(field("email").selectionStart).toBe(2);
    expect(field("email").selectionEnd).toBe(4);
  });

  it("lets the server set a textarea's text A, then B, then A again", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n`, `<textarea name="note">`, `</textarea></form>`],
      0: "",
      1: "A",
    });
    const note = () => document.querySelector('[name="note"]') as HTMLTextAreaElement;
    note().value = "typed";
    client.updateDOM(wrapper, { 1: "B" });
    expect(note().value).toBe("B");
    note().value = "typed again";
    client.updateDOM(wrapper, { 1: "A" });
    expect(note().value).toBe("A");
  });

  it("keeps typed text in a textarea that was empty at first", () => {
    client.updateDOM(wrapper, {
      s: [`<form><textarea name="note">`, `</textarea></form><p>`, `</p>`],
      0: "",
      1: "0",
    });
    const note = document.querySelector('[name="note"]') as HTMLTextAreaElement;
    client.updateDOM(wrapper, { 0: "a" });
    expect(note.value).toBe("a");
    note.value = "ab";
    client.updateDOM(wrapper, { 1: "1" });
    expect(note.value).toBe("ab");
    expect(note.defaultValue).toBe("a"); // form.reset() goes back to the server's text
    client.updateDOM(wrapper, { 0: "" });
    expect(note.value).toBe("");
  });

  it("sets the value before the default text, so that Chrome puts the caret at the end", () => {
    client.updateDOM(wrapper, { s: [`<form><textarea name="note">`, `</textarea></form>`], 0: "" });
    const note = document.querySelector('[name="note"]') as HTMLTextAreaElement;
    const own = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "defaultValue")!;
    let valueThen = "not set";
    Object.defineProperty(note, "defaultValue", {
      get: () => own.get!.call(note),
      set: (text) => {
        valueThen = note.value;
        own.set!.call(note, text);
      },
    });
    client.updateDOM(wrapper, { 0: "saved" });
    expect([valueThen, note.value, own.get!.call(note)]).toEqual(["saved", "saved", "saved"]);
  });

  it("keeps typed text in a textarea whose class changes three times", () => {
    client.updateDOM(wrapper, {
      s: [`<form><textarea name="note" class="`, `">`, `</textarea></form>`],
      0: "c0",
      1: "a",
    });
    const note = document.querySelector('[name="note"]') as HTMLTextAreaElement;
    note.value = "ab";
    for (const name of ["c1", "c2", "c3"]) {
      client.updateDOM(wrapper, { 0: name });
      expect(note.className).toBe(name);
      expect(note.value).toBe("ab");
      expect(note.defaultValue).toBe("a");
    }
    client.updateDOM(wrapper, { 0: `c4" data-lvt-force-update="` });
    expect(note.value).toBe("a");
  });

  it("takes the server's value for a hidden input, as before", () => {
    client.updateDOM(wrapper, {
      s: [`<form><input type="hidden" name="id" value="7"`, `></form>`],
      0: "",
    });
    const hidden = document.querySelector('[name="id"]') as HTMLInputElement;
    hidden.value = "set-by-script";
    client.updateDOM(wrapper, { 0: ` data-x="1"` });
    expect((document.querySelector('[name="id"]') as HTMLInputElement).value).toBe("7");
  });

  it("lets the server win when it changes the value attribute", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n`, `<label><input name="email" value="`, `"></label></form>`],
      0: "",
      1: "old@example.com",
    });
    field("email").value = "typed";
    client.updateDOM(wrapper, { 0: { s: [`<p>warn</p>`] }, 1: "new@example.com" });
    expect(field("email").value).toBe("new@example.com");
  });

  it("lets data-lvt-force-update win on a moved field", () => {
    client.updateDOM(wrapper, {
      s: [`<form>\n`, `<label><input name="email"`, `></label></form>`],
      0: "",
      1: "",
    });
    field("email").value = "typed";
    client.updateDOM(wrapper, { 0: { s: [`<p>warn</p>`] }, 1: ` data-lvt-force-update` });
    expect(field("email").value).toBe("");
  });

  it("pairs repeated names by position, as before", () => {
    const form = (q: string) => `<form><input name="q" value="${q}"></form>\n`;
    client.updateDOM(wrapper, { s: [``, `${form("one")}${form("two")}`], 0: "" });
    const before = Array.from(wrapper.querySelectorAll('[name="q"]')) as HTMLInputElement[];
    client.updateDOM(wrapper, { 0: { s: [`<p>results</p>`] } });
    const after = Array.from(wrapper.querySelectorAll('[name="q"]')) as HTMLInputElement[];
    expect(after.map((i) => i.value)).toEqual(["one", "two"]);
    expect(before.length).toBe(2);
  });
});

describe("controlKey", () => {
  function el(html: string): Element {
    const t = document.createElement("template");
    t.innerHTML = html;
    return t.content.firstElementChild as Element;
  }

  it("keys named editable controls only", () => {
    expect(controlKey(el(`<input name="email">`))).toBe("lvt-ctl:|email");
    expect(controlKey(el(`<textarea name="note"></textarea>`))).toBe("lvt-ctl:|note");
    expect(controlKey(el(`<input type="radio" name="size" value="m">`))).toBe("lvt-ctl:|size=m");
    expect(controlKey(el(`<input type="checkbox" name="ok">`))).toBe("lvt-ctl:|ok=on");
    for (const html of [`<input>`, `<input name="">`, `<input type="hidden" name="id">`, `<input type="submit" name="go">`, `<button name="go"></button>`, `<select name="s"></select>`, `<div name="x"></div>`]) {
      expect(controlKey(el(html))).toBeUndefined();
    }
  });

  it("scopes the key by the nearest keyed ancestor", () => {
    const row = el(`<li data-key="r7"><form><input name="qty"></form></li>`);
    expect(controlKey(row.querySelector("input") as Element)).toBe("lvt-ctl:r7|qty");
  });

  it("counts each key once per root and keeps the highest count", () => {
    const a = el(`<div><input name="q"><input name="x"></div>`);
    const b = el(`<div><input name="q"><input name="q"></div>`);
    const counts = countControlKeys(a, b);
    expect(counts.get("lvt-ctl:|q")).toBe(2);
    expect(counts.get("lvt-ctl:|x")).toBe(1);
  });
});

describe("typed values in keyed rows", () => {
  beforeEach(() => {
    jest.spyOn(console, "debug").mockImplementation(() => {});
    document.body.replaceChildren();
    const w = document.createElement("div");
    w.setAttribute("data-lvt-id", "rows");
    document.body.appendChild(w);
  });
  afterEach(() => jest.restoreAllMocks());

  it("keeps a row's typed values when an update inserts before them", () => {
    const wrapper = document.body.firstElementChild as HTMLElement;
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, {
      s: ["<ul>", "</ul>"],
      0: {
        d: [
          { 0: "r1", 1: "" },
          { 0: "r2", 1: "" },
        ],
        s: ['<li data-key="', '"><form>', '<input name="qty"><input name="note"></form></li>'],
        m: { idKey: "0" },
      },
    } as any);
    const input = (row: string, name: string) =>
      wrapper.querySelector(`[data-key="${row}"] [name="${name}"]`) as HTMLInputElement;
    input("r1", "qty").value = "3";
    input("r1", "note").value = "typed";
    input("r2", "qty").value = "7";

    client.updateDOM(wrapper, { 0: [["u", "r1", { 1: { s: ["<p>Only 2 left</p>"] } }]] } as any);

    expect(wrapper.querySelector('[data-key="r1"] p')?.textContent).toBe("Only 2 left");
    expect(input("r1", "qty").value).toBe("3");
    expect(input("r1", "note").value).toBe("typed");
    expect(input("r2", "qty").value).toBe("7");
  });
});

describe("a successful submit clears the submitted fields", () => {
  it("resets a field moved into a rebuilt form by a flash above it", () => {
    document.body.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "flash-form");
    document.body.appendChild(wrapper);
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, {
      s: [`<div>`, `<form method="POST" name="add"><fieldset><input type="text" name="item"><button name="add">Add</button></fieldset></form></div>`],
      0: "",
    } as any);
    const form = wrapper.querySelector("form") as HTMLFormElement;
    const item = () => wrapper.querySelector('[name="item"]') as HTMLInputElement;
    item().value = "Test Item";
    (client as any).formLifecycleManager.setActiveSubmission(form, null, null);

    client.updateDOM(wrapper, { 0: { s: [`<p class="flash">Added item</p>`] } } as any, { success: true, errors: {} } as any);

    expect(wrapper.querySelector(".flash")?.textContent).toBe("Added item");
    expect(item().value).toBe("");
  });

  it("resets a moved textarea to its rendered text", () => {
    document.body.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "flash-form-note");
    document.body.appendChild(wrapper);
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, {
      s: [`<div>`, `<form method="POST" name="add"><textarea name="note"></textarea><button name="add">Add</button></form></div>`],
      0: "",
    } as any);
    const form = wrapper.querySelector("form") as HTMLFormElement;
    const note = () => wrapper.querySelector('[name="note"]') as HTMLTextAreaElement;
    note().value = "typed";
    (client as any).formLifecycleManager.setActiveSubmission(form, null, null);
    client.updateDOM(wrapper, { 0: { s: [`<p class="flash">Added</p>`] } } as any, { success: true, errors: {} } as any);
    expect(note().value).toBe("");
  });

  it("keeps the fields when the submit failed", () => {
    document.body.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "flash-form-err");
    document.body.appendChild(wrapper);
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, {
      s: [`<div>`, `<form method="POST" name="add"><input type="text" name="item"><button name="add">Add</button></form></div>`],
      0: "",
    } as any);
    const form = wrapper.querySelector("form") as HTMLFormElement;
    (wrapper.querySelector('[name="item"]') as HTMLInputElement).value = "Test Item";
    (client as any).formLifecycleManager.setActiveSubmission(form, null, null);

    client.updateDOM(wrapper, { 0: { s: [`<p class="flash">Not added</p>`] } } as any, { success: false, errors: { item: "taken" } } as any);

    expect((wrapper.querySelector('[name="item"]') as HTMLInputElement).value).toBe("Test Item");
  });
});

describe("a successful submit resets checkboxes and radios to the rendered state", () => {
  function mount(id: string, form: string) {
    document.body.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", id);
    document.body.appendChild(wrapper);
    const client = new LiveTemplateClient();
    client.updateDOM(wrapper, { s: [`<div>`, form + `</div>`], 0: "" } as any);
    const submit = (success: boolean) => {
      (client as any).formLifecycleManager.setActiveSubmission(wrapper.querySelector("form"), null, null);
      client.updateDOM(wrapper, { 0: "<p>done</p>" } as any, { success, errors: success ? {} : { urgent: "no" } } as any);
    };
    const box = (sel: string) => wrapper.querySelector(sel) as HTMLInputElement;
    return { client, wrapper, submit, box };
  }

  it("unticks a checkbox the user ticked", () => {
    const { submit, box } = mount("cb-reset", `<form method="POST"><input type="checkbox" name="urgent" value="yes"><button>Add</button></form>`);
    box('[name="urgent"]').checked = true;
    submit(true);
    expect(box('[name="urgent"]').checked).toBe(false);
  });

  it("ticks again a checkbox the server rendered ticked, after a refresh in between", () => {
    const { client, wrapper, submit, box } = mount("cb-reset-on", `<form method="POST"><input type="checkbox" name="urgent" value="yes" checked><button>Add</button></form>`);
    box('[name="urgent"]').checked = false;
    client.updateDOM(wrapper, { 0: "<p>refresh</p>" } as any);
    expect(box('[name="urgent"]').checked).toBe(false);
    submit(true);
    expect(box('[name="urgent"]').checked).toBe(true);
  });

  it("puts a radio group back on the rendered choice", () => {
    const { submit, box } = mount("radio-reset", `<form method="POST"><input type="radio" name="size" value="s" checked><input type="radio" name="size" value="l"><button>Add</button></form>`);
    box('[value="l"]').checked = true;
    submit(true);
    expect(box('[value="s"]').checked).toBe(true);
    expect(box('[value="l"]').checked).toBe(false);
  });

  it("keeps the user's tick when the submit failed", () => {
    const { submit, box } = mount("cb-keep", `<form method="POST"><input type="checkbox" name="urgent" value="yes"><button>Add</button></form>`);
    box('[name="urgent"]').checked = true;
    submit(false);
    expect(box('[name="urgent"]').checked).toBe(true);
  });
});
