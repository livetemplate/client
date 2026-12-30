/** When an input keeps its file: the table of the plan, and what Patch changes in a form. */
import { kindOf } from "../dom/controls";
import { noteRows } from "../state/note-rows";
import type { TreeNode } from "../types";
import { decideFile, FormChanges, type AnsweredAction, type FileDecision, type InputFacts } from "../upload/file-rule";
import * as nodes from "../utils/read-node";
import { choose, chosen } from "./helpers/choose-file";
import { PatchPage } from "./helpers/patch-page";

const submit = (worked = true, more: Partial<AnsweredAction> = {}): AnsweredAction => ({ by: "submit", worked, ...more });
const refused = submit(false);
const click = (more: Partial<AnsweredAction> = {}): AnsweredAction => ({ by: "action", worked: true, ...more });
const save = (worked = true): AnsweredAction => ({ by: "save", worked });
const upload = (more: Partial<AnsweredAction> = {}): AnsweredAction => ({ by: "upload", worked: true, ...more });

/** "k4 stays", for example. */
const said = ({ line, stays }: FileDecision): string => `${line} ${stays ? "stays" : "empty"}`;

describe("the table", () => {
  const cases: [string, AnsweredAction[], InputFacts][] = [
    ["k1 empty", [refused], { reset: true, sameKey: true }],
    ["k2 empty", [refused], { moved: true }],
    ["k3 empty", [submit()], { sameKey: true }],
    ["k3 empty", [click({ used: true })], {}],
    ["k3 empty", [upload({ used: true })], {}],
    ["k3 empty", [refused, submit()], {}],
    ["k4 stays", [refused], { record: "other", changed: true }],
    ["k4 stays", [click()], { sameKey: true, record: "other", changed: true }],
    ["k4 stays", [], { sameKey: true, changed: true }],
    ["k4 stays", [submit()], { sameKey: true, preserve: true }],
    ["k4 stays", [submit(true, { isLater: true })], { sameKey: true }],
    ["k5 empty", [save()], { record: "other" }],
    ["k5 empty", [], { record: "other" }],
    ["k5 empty", [submit(true, { isLater: true })], { record: "other" }],
    ["k5 empty", [submit()], { record: "other", preserve: true }],
    ["k5 empty", [refused, click()], { record: "other" }],
    ["k6 stays", [save()], { record: "changed", changed: true }],
    ["k6 stays", [upload()], { record: "changed", changed: true }],
    ["k7 empty", [], { record: "changed", changed: true }],
    ["k7 empty", [submit(true, { isLater: true })], { record: "changed", changed: true }],
    ["k7 empty", [click()], { changed: true }],
    ["k7 empty", [click({ worked: false })], { changed: true }],
    ["k7 empty", [save(), click()], { changed: true }],
    ["k8 stays", [click()], {}],
    ["k8 stays", [], { changed: true }],
    ["k8 stays", [submit()], { preserve: true, changed: true }],
    ["k8 stays", [submit(true, { isLater: true })], { changed: true }],
    ["k8 stays", [click({ worked: false, used: true })], {}],
  ];
  it.each(cases)("%s after %j with %j", (wanted, actions, facts) => {
    expect(said(decideFile(actions, facts))).toBe(wanted);
  });

  it("never keeps a file in a record that the client can see is a different one", () => {
    let n = 0;
    const either = [false, true];
    const causes = [[], [refused], ...[submit(), save(), upload(), upload({ used: true }), click(), click({ used: true })].map((action) => [action])];
    for (const cause of causes) for (const isLater of either) for (const preserve of either) for (const changed of either)
      for (const key of ["none", "same", "changed"]) for (const record of [undefined, "other", "changed"] as const) {
        n++;
        const actions = cause.map((action) => ({ ...action, isLater }));
        const isOther = key === "changed" || (key === "none" && record === "other" && cause[0] !== refused);
        const { stays } = decideFile(actions, { moved: key === "changed", sameKey: key === "same", record, changed, preserve });
        if (isOther) expect([cause, isLater, preserve, changed, key, record, stays]).toEqual([cause, isLater, preserve, changed, key, record, false]);
      }
    expect(n).toBe(576);
  });
});

/** A template: the texts between the slots are its statics. */
const t = (statics: TemplateStringsArray, ...slots: unknown[]): any => ({ s: [...statics], ...slots });
/** The rows of a list. Without a data-key, core knows each one by a hash of its content. */
const list = (rows: any[]): any => {
  if (!rows.length) return "";
  const isKeyed = rows[0].s[0].endsWith(` data-key="`);
  const d = rows.map(({ s: _, ...slots }) => ({ _k: isKeyed ? slots[0] : hash(JSON.stringify(slots)), ...slots }));
  return { s: rows[0].s, d, m: { idKey: isKeyed ? "0" : "_k" } };
};
const hash = (text: string): string => Array.from(text).reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 0xffffffffffff, 7).toString(16).padStart(12, "0");

/** The calls that Patch makes when it asks the rule: before each change, only if an input has a file. */
class FilePage extends PatchPage {
  private readonly rows = new WeakSet<Element>();
  private files?: FormChanges;

  constructor(tree: any) {
    super(tree);
    const { hooks } = this;
    // The first question of an update, after the client noted the keys of the new rows.
    hooks.owned = () => {
      this.files = new FormChanges(this.withFile(), this.keys, (el) => this.rows.has(el));
      return [];
    };
    hooks.before = (live) => this.files?.changes(live);
    this.findRows();
  }

  input(name = "photo"): HTMLInputElement {
    return this.find<HTMLInputElement>(`[name="${name}"]`);
  }

  /** The next state of the page, and the line for each input that had a file. */
  update(tree: any, actions: AnsweredAction[] = [], reset = false): string {
    const inputs = this.withFile();
    this.show(JSON.parse(JSON.stringify(tree)) as TreeNode);
    const { files } = this;
    this.files = undefined;
    this.findRows();
    return inputs.map((input) => {
      if (!input.isConnected) return "gone";
      const decision = files!.decide(input, actions, reset);
      if (!decision.stays) input.value = "";
      return said(decision);
    }).join();
  }

  /** The part of the page that Patch changes now. */
  changing(node: Node | null): FormChanges | undefined {
    return node && this.root.contains(node) ? this.files : undefined;
  }

  private withFile(): HTMLInputElement[] {
    return (this.all("input") as HTMLInputElement[]).filter((el) => kindOf(el) === "file" && el.files?.length);
  }

  /** An element that was a row stays one, because it is asked about when it goes. */
  private findRows(): void {
    noteRows(this.root, this.tree, this.memory);
    const look = (node: any): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node.d)) {
        for (const parent of [this.root, ...this.all("*")]) for (const row of this.memory.rowsOf(node, parent) ?? []) if (row) this.rows.add(row);
      }
      Object.values(node).forEach(look);
    };
    look(this.tree);
  }
}

let now: FilePage | undefined;
const real = { ...nodes };
const nodeValue = Object.getOwnPropertyDescriptor(Node.prototype, "nodeValue")!;

beforeEach(() => {
  jest.spyOn(nodes, "insertBefore").mockImplementation((parent, node, next) => {
    now?.changing(parent)?.comes(node, parent as Element);
    return real.insertBefore(parent, node, next);
  });
  jest.spyOn(nodes, "removeNode").mockImplementation((node) => {
    now?.changing(node)?.leaves(node);
    real.removeNode(node);
  });
  jest.spyOn(nodes, "moveNode").mockImplementation((parent, node, next) => {
    now?.changing(node)?.leaves(node);
    now?.changing(parent)?.comes(node, parent);
    real.moveNode(parent, node, next);
  });
  jest.spyOn(Node.prototype, "nodeValue", "set").mockImplementation(function (this: Node, value) {
    now?.changing(this)?.changesText(this, value);
    nodeValue.set!.call(this, value);
  });
});
afterEach(() => {
  now = undefined;
  jest.restoreAllMocks();
});

function open(tree: any): FilePage {
  now = new FilePage(tree);
  choose(now.input(), "ann.jpg");
  return now;
}

const photo = `<input type="file" name="photo">`;
const type = (page: FilePage, name: string, value: string) => void (page.input(name).value = value);

describe("the cases of the plan", () => {
  it("lvt-form:preserve: the third record gets the file that the input still shows", () => {
    const at = (names: string[]) => t`<ul>${list(names.map((name) => t`<li>${name}</li>`))}</ul><form lvt-form:preserve><input name="name">${photo}</form>`;
    const page = open(at(["Ann"]));
    expect(page.update(at(["Ann", "Bob"]), [submit()])).toBe("k8 stays");
    expect(chosen(page.input())).toBe("ann.jpg");
  });

  it("a submit is refused, and the input gets a class, aria-invalid and an error in front of it", () => {
    const at = (error: any, look: string) => t`<form>${error}<input type="file" name="photo" class="${look}" aria-invalid="${look && "true"}"></form>`;
    const page = open(at("", ""));
    expect(page.update(at(t`<p>no</p>`, "bad"), [refused])).toBe("k4 stays");
    expect([page.input().className, chosen(page.input())]).toEqual(["bad", "ann.jpg"]);
  });

  it.each([["k4 stays", `<form data-key="7">`], ["k7 empty", "<form>"]])("a click removes the error of a refused form: %s with %s", (wanted, form) => {
    const at = (error: any) => ({ s: [form, `${photo}</form>`], 0: error });
    const page = open(at(""));
    expect(page.update(at(t`<p>no</p>`), [refused])).toBe("k4 stays");
    expect(page.update(at(""), [click()])).toBe(wanted);
  });

  it("a click opens Bob, and his data comes later through Async", () => {
    const at = (busy: any, title: string) => t`${busy}<form><h2>${title}</h2>${{ s: [photo] }}</form>`;
    const page = open(at("", "Ann"));
    expect(page.update(at(t`<p>wait</p>`, "Ann"), [click()])).toBe("k8 stays");
    expect(page.update(at("", "Bob"), [click()])).toBe("k7 empty");
  });

  it("the next file after a submit that worked stays when the Async of this submit ends", () => {
    const at = (state: string) => t`<form><p>${state}</p>${{ s: [photo] }}</form>`;
    const page = open(at(""));
    expect(page.update(at("saving"), [submit()])).toBe("k3 empty");
    choose(page.input(), "next.jpg");
    expect(page.update(at("saved"), [submit(true, { isLater: true })])).toBe("k8 stays");
  });

  describe("Save and next saves Ann and opens Bob, and the user chose a photo during the save", () => {
    const at = (form: string, id: string, name: string) => ({ s: [`${form}<input type="hidden" name="id" value="`, `"><input name="name" value="`, `">${photo}</form>`], 0: id, 1: name });
    it.each(["<form>", "<form lvt-form:preserve>"])("with %s", (form) => {
      const page = open(at(form, "1", "Ann"));
      type(page, "name", "Anna");
      expect(page.update(at(form, "2", "Bob"), [submit(true, { isLater: true })])).toBe("k5 empty");
    });
    it.each(["<form>", "<form lvt-form:preserve>"])("without a hidden id, with %s", (form) => {
      const page = open(at(form, "", "Ann"));
      type(page, "name", "Anna");
      expect(page.update(at(form, "", "Bob"), [submit(true, { isLater: true })])).toBe("k5 empty");
    });
    it("and it opens no other record", () => {
      const page = open(at("<form>", "1", "Ann"));
      type(page, "name", " Anna");
      expect(page.update(at("<form>", "1", "Anna"), [submit(true, { isLater: true })])).toBe("k8 stays");
    });
    it("and the new record gets its first id", () => {
      const page = open(at("<form>", "", ""));
      type(page, "name", "Anna");
      expect(page.update(at("<form>", "1", "Anna"), [submit(true, { isLater: true })])).toBe("k7 empty");
    });
  });

  it("a new customer saves by itself, and its key is in the address", () => {
    const at = (id: string, likes: string) => t`<b>${likes}</b><form data-key="x81k"><input type="hidden" name="id" value="${id}"><i>${likes}</i>${{ s: [photo] }}</form>`;
    const page = open(at("", "1"));
    expect(page.update(at("7", "1"), [save()])).toBe("k4 stays");
    expect(page.update(at("7", "2"))).toBe("k4 stays"); // the first tree after a break
    expect(page.update(at("", "3"), [click()])).toBe("k4 stays"); // Like, without a WebSocket
  });

  it("a <select> in the form saves by itself and opens Bob", () => {
    const at = (id: string) => t`<form><input type="hidden" name="id" value="${id}"><select name="who"><option value="1" ${id === "1" ? "selected" : ""}>Ann</option><option value="2" ${id === "2" ? "selected" : ""}>Bob</option></select>${{ s: [photo] }}</form>`;
    const page = open(at("1"));
    page.find<HTMLSelectElement>("select").value = "2";
    expect(page.update(at("2"), [save()])).toBe("k5 empty");
  });

  describe("Ann to Bob in one pane", () => {
    const fields: [string, (one: boolean) => any][] = [
      ["a hidden id", (one) => t`<input type="hidden" name="id" value="${one ? "1" : "2"}">`],
      ["an email", (one) => t`<input type="email" name="email" value="${one ? "a@x.de" : "b@x.de"}">`],
      ["a comment", (one) => t`<textarea name="about">${one ? "tall" : "small"}</textarea>`],
      ["a select", (one) => t`<select name="team"><option value="a"${one ? " selected" : ""}>A</option><option value="b"${one ? "" : " selected"}>B</option></select>`],
      ["a select with other options", (one) => t`<select name="team">${one ? t`<option value="a" selected>A</option>` : t`<option value="b" selected>B</option><option value="c">C</option>`}</select>`],
      ["radio buttons", (one) => t`<input type="radio" name="team" value="a" ${one ? "checked" : ""}><input type="radio" name="team" value="b" ${one ? "" : "checked"}>`],
      ["the value of a button", (one) => t`<button name="save" value="${one ? "1" : "2"}">Save</button>`],
      ["the data-* of a button", (one) => t`<button name="save" data-id="${one ? "1" : "2"}">Save</button>`],
      ["the address of a button", (one) => t`<button formaction="/people/${one ? "1" : "2"}">Save</button>`],
      ["a hidden id in a new element", (one) => (one ? t`<p><input type="hidden" name="id" value="1"></p>` : t`<div><input type="hidden" name="id" value="2"></div>`)],
      ["a hidden id in a keyed element that is no row", (one) => t`<div data-key="x"><input type="hidden" name="id" value="${one ? "1" : "2"}"></div>`],
    ];
    describe.each(fields)("with %s", (_, field) => {
      const at = (one: boolean, front: any = "") => t`<section data-key="pane">${front}<form>${field(one)}${{ s: [photo] }}</form></section>`;
      it.each([["a click", [click()]], ["a push", []], ["a save", [save()]]])("after %s", (_, actions) => {
        expect(open(at(true)).update(at(false), actions)).toBe("k5 empty");
      });
      it("with a new element in front", () => {
        expect(open(at(true)).update(at(false, t`<h2>Bob</h2>`), [click()])).toMatch(/^(k5 empty|gone)$/);
      });
    });

    it.each([["id", `<form id="p`], ["data-*", `<form data-person="p`], ["action", `<form action="/people/`]])("with the %s of the form", (_, start) => {
      const at = (id: string) => ({ s: [start, `">${photo}</form>`], 0: id });
      expect(open(at("1")).update(at("2"))).toBe("k5 empty");
    });
  });

  it.each([
    ["a title", (one: boolean) => t`<form><h2>${one ? "Ann" : "Bob"}</h2>${{ s: [photo] }}<button name="save">Save</button></form>`],
    ["the text of a button", (one: boolean) => t`<form>${{ s: [photo] }}<button name="save">Save ${one ? "Ann" : "Bob"}</button></form>`],
    ["the class of the input", (one: boolean) => t`<form><input type="file" name="photo" class="${one ? "a" : "b"}"></form>`],
    ["the name of the form", (one: boolean) => t`<form name="${one ? "add" : "edit"}">${{ s: [photo] }}</form>`],
  ])("the user opens Bob, and only %s changes", (_, at) => {
    expect(open(at(true)).update(at(false), [click()])).toBe("k7 empty");
    expect(open(at(true)).update(at(false))).toBe("k8 stays");
  });

  it.each([["with keys", true], ["without keys", false]])("inline edits of a list %s, and the user opens Bob", (_, hasKeys) => {
    const row = (name: string, isOpen: boolean) => {
      const inside = isOpen ? t`<form><input name="name" value="${name}">${{ s: [photo] }}</form>` : t`<b>${name}</b>`;
      return hasKeys ? t`<li data-key="${name}">${inside}</li>` : t`<li>${inside}</li>`;
    };
    const at = (name: string) => t`<ul>${list(["Ann", "Bob"].map((n) => row(n, n === name)))}</ul>`;
    const page = open(at("Ann"));
    expect(page.update(at("Bob"), [click()])).toMatch(/gone|empty/);
    expect(chosen(page.input())).toBe("");
  });

  it("an input that goes to a different row or form is empty", () => {
    const at = (key: string) => t`<div data-key="${key}"><form>${{ s: [photo] }}</form></div>`;
    const page = new FilePage(at("ann"));
    choose(page.input(), "ann.jpg");
    const files = new FormChanges([page.input()], page.keys, () => false);
    const other = document.createElement("form");
    page.find("div").append(other);
    other.append(page.input());
    expect(said(files.decide(page.input(), [refused]))).toBe("k2 empty");
    const again = new FormChanges([page.input()], page.keys, () => false);
    page.find("div").dataset.key = "bob";
    expect(said(again.decide(page.input(), [refused]))).toBe("k2 empty");
  });

  it.each([true, false])("cards without a form, and a new card comes in front. Keys: %s", (hasKeys) => {
    const card = (name: string) => (hasKeys ? t`<div data-key="${name}"><h2>${name}</h2>${{ s: [photo] }}</div>` : t`<div><h2>${name}</h2>${{ s: [photo] }}</div>`);
    const at = (...names: string[]) => t`<main>${list(names.map(card))}</main>`;
    const page = open(at("Ann", "Bob"));
    page.update(at("Zoe", "Ann", "Bob"), [click()]);
    for (const el of page.all("main > div")) {
      const file = chosen(el.querySelector("input"));
      if (file) expect(el.querySelector("h2")!.textContent).toBe("Ann");
    }
    if (hasKeys) expect(chosen(page.all("input")[1])).toBe("ann.jpg");
  });

  it("the user removes an old attachment, or a different person adds one", () => {
    const row = (id: string) => t`<li data-key="${id}"><input type="hidden" name="old" value="${id}"><button name="drop" value="${id}">x</button></li>`;
    const changed = (rows: any, value: string) => ({ ...rows, d: rows.d.map((slots: any, i: number) => (i ? slots : { ...slots, 1: value, 2: value })) });
    const at = (...ids: string[]) => t`<form><ul>${list(ids.map(row))}</ul>${{ s: [photo] }}</form>`;
    const page = open(at("1", "2", "3"));
    expect(page.update(at("1", "3"), [click()])).toBe("k8 stays");
    expect(page.update(at("1", "3", "4"))).toBe("k8 stays");
    expect(page.update({ ...at("1", "3", "4"), 0: changed(at("1", "3", "4")[0], "9") }, [click()])).toBe("k8 stays");
    expect(page.update(at())).toBe("k8 stays");
  });

  it.each([["k4 stays", ` data-key="x81k"`], ["k6 stays", ""]])("an automatic save makes the record: %s with a form%s", (wanted, key) => {
    const at = (name: string, id: string, title: string) => ({
      s: [`<form${key} name="`, `"><input type="hidden" name="id" value="`, `"><input name="title" value="`, `">${photo}</form>`],
      0: name, 1: id, 2: title,
    });
    const page = open(at("add", "", ""));
    type(page, "title", "Miller & S");
    expect(page.update(at("update", "7", "Miller"), [save()])).toBe(wanted);
  });

  it("a <select> in the form for a new record saves by itself and opens Bob", () => {
    const at = (key: string, name: string) => t`<main><form data-key="${key}"><input name="name" value="${name}">${{ s: [photo] }}</form></main>`;
    const page = open(at("x81k", ""));
    expect(page.update(at("2", "Bob"), [save()])).toMatch(/gone|k2 empty/);
    expect(chosen(page.input())).toBe("");
  });
});

describe("what counts as a change of the record", () => {
  const form = (fields: any) => t`<form>${fields}${{ s: [photo] }}</form>`;

  it("a save sends the typed name back, also in the form of the app", () => {
    const at = (price: string) => form(t`<input name="price" value="${price}">`);
    const page = open(at("5"));
    type(page, "price", "7");
    expect(page.update(at("7.00"), [save()])).toBe("k6 stays");
    // The user is not in a save any more, and nobody typed this.
    page.input("price").value = "7.00";
    expect(page.update(at("9.00"), [save()])).toBe("k5 empty");
  });

  it("a submit with lvt-form:preserve sends the typed values back", () => {
    const at = (name: string, isOn: boolean) => t`<form lvt-form:preserve><input name="name" value="${name}"><input type="checkbox" name="on" ${isOn ? "checked" : ""}>${{ s: [photo] }}</form>`;
    const page = open(at("Ann", false));
    type(page, "name", "Anna");
    page.input("on").checked = true;
    expect(page.update(at("Anna", true), [submit()])).toBe("k8 stays");
  });

  it("a hidden id that goes away", () => {
    const at = (id: string) => form(t`<input type="hidden" name="id" value="${id}">`);
    expect(open(at("1")).update(at(""))).toBe("k7 empty");
  });

  it("two hidden fields in a different order are the same record", () => {
    const at = (first: string, second: string) => form(t`${first}${second}`);
    const [id, token] = [`<input type="hidden" name="id" value="1">`, `<input type="hidden" name="token" value="x">`];
    expect(open(at(id, token)).update(at(token, id))).toBe("k8 stays");
  });

  it("a field outside the form with form=, and one in a different form", () => {
    const at = (one: string, two: string) => t`<form id="f">${{ s: [photo] }}</form><input type="hidden" name="id" form="f" value="${one}"><form><input type="hidden" name="id" value="${two}"></form>`;
    const page = open(at("1", "1"));
    expect(page.update(at("1", "2"), [click()])).toBe("k8 stays");
    expect(page.update(at("2", "2"))).toBe("k5 empty");
  });

  it("an input in no form", () => {
    const at = (id: string, likes: string) => t`<b>${likes}</b><button name="next" value="${likes}">Next</button><input type="hidden" name="id" value="${id}">${{ s: [photo] }}`;
    const page = open(at("1", "1"));
    expect(page.update(at("1", "2"), [click()])).toBe("k8 stays");
    expect(page.update(at("2", "2"))).toBe("k5 empty");
  });

  it("a row with the input in it counts", () => {
    const row = (id: string) => t`<li><input type="hidden" name="line" value="${id}">${{ s: [photo] }}</li>`;
    const at = (...ids: string[]) => t`<form><ul>${list(ids.map(row))}</ul></form>`;
    const page = open(at("1"));
    expect(page.update(at("2"))).toMatch(/gone|empty/);
  });

  it("a reset by the app", () => {
    const at = () => form("");
    expect(open(at()).update(at(), [refused], true)).toBe("k1 empty");
  });

  it("spaces and comments are no change", () => {
    const at = (space: string) => form(t`<p>x</p>${space}<p>y</p>`);
    const page = open(at(""));
    expect(page.update(at(" \n "), [click()])).toBe("k8 stays");
    expect(page.update(at(" "), [click()])).toBe("k8 stays");
    expect(page.update(at(""), [click()])).toBe("k8 stays");
  });
});

describe("with 2,000 rows", () => {
  const row = (id: number, name: string) => t`<li data-key="${String(id)}"><form><input type="hidden" name="id" value="${String(id)}"><b>${name}</b><input type="file" name="photo"></form></li>`;
  const at = (name: string) => t`<h1>${name}</h1><ul>${list(Array.from({ length: 2000 }, (_, i) => row(i, i === 1999 ? name : "x")))}</ul>`;

  it.each([0, 1, 20])("reads no form before the update and only the changed one in it, with %d files", (files) => {
    const page = (now = new FilePage(at("one")));
    const inputs = page.all("input[type=file]") as HTMLInputElement[];
    inputs.slice(0, files).forEach((input) => choose(input, "a.jpg"));
    const elements = jest.spyOn(HTMLFormElement.prototype, "elements", "get");
    const notes = jest.spyOn(FormChanges.prototype as any, "add");
    expect(page.update(at("two"), [click()])).toBe(Array(files).fill("k8 stays").join());
    expect(elements.mock.calls.length).toBe(0);
    expect(notes.mock.calls.length).toBeLessThan(10);
  });
});
