/**
 * An input that an update does not change keeps its file. A changed or moved input is
 * empty, because the client cannot know if it is for a different record. The tests
 * with "until M5f" empty more than a user wants, and M5f changes them.
 */

import { LiveTemplateClient } from "../livetemplate-client";
import { UploadHandler } from "../upload/upload-handler";
import { choose, chosen } from "./helpers/choose-file";

/** Whether the page is this HTML. The order of the attributes does not matter. */
function shows(source: string): boolean {
  const page = document.createElement("div");
  page.innerHTML = source;
  return Array.from(page.childNodes).every((node, i) => node.isEqualNode(wrapper.childNodes[i]));
}

let client: LiveTemplateClient;
let wrapper: HTMLElement;

const input = (selector = "[type=file]") => wrapper.querySelector(selector) as HTMLInputElement;

beforeEach(() => {
  jest.spyOn(UploadHandler.prototype, "startUpload").mockResolvedValue(); // it has no connection
  document.body.replaceChildren();
  wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", "file-input");
  document.body.appendChild(wrapper);
  client = new LiveTemplateClient();
});

describe("an update of a file input", () => {
  it.each([
    ["a usual input", `name="doc"`],
    ["an input with lvt-upload", `name="doc" lvt-upload="doc"`],
    ["an input with lvt-upload and no name", `lvt-upload="doc"`],
    ["an input without a name", ``],
  ])("changes the attributes of %s and empties it, until M5f", (_, attrs) => {
    client.updateDOM(wrapper, { s: [`<form><input type="file" ${attrs}`, `></form>`], 0: "" });
    const before = input();
    choose(before, "a.txt");

    client.updateDOM(wrapper, { 0: ` class="bad" aria-invalid="true"` });
    expect(input()).toBe(before);
    expect([input().className, input().getAttribute("aria-invalid")]).toEqual(["bad", "true"]);
    expect(chosen(input())).toBe("");

    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: ` class="good" disabled` });
    expect([input().className, input().hasAttribute("aria-invalid"), input().disabled]).toEqual(["good", false, true]);
    expect(chosen(input())).toBe("");

    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: "" });
    expect([input().hasAttribute("class"), input().disabled]).toEqual([false, false]);
    expect(chosen(input())).toBe("");
  });

  it.each(["id", "name", "lvt-upload", "form"])("does not give the file to a field with a different %s", (attr) => {
    client.updateDOM(wrapper, { s: [`<form><input type="file" ${attr}="`, `"></form>`], 0: "passport" });
    choose(input(), "passport.jpg");

    client.updateDOM(wrapper, { 0: "photo" });
    expect(input().getAttribute(attr)).toBe("photo");
    expect(chosen(input())).toBe("");
  });

  it.each(["id", "name"])("does not keep the file when the class and the %s of the form change", (attr) => {
    client.updateDOM(wrapper, {
      s: [`<form ${attr}="`, `"><input type="file" name="photo" class="`, `"></form>`],
      0: "one",
      1: "",
    });
    choose(input(), "one.txt");
    client.updateDOM(wrapper, { 0: "two", 1: "bad" });
    expect(chosen(input())).toBe("");
  });

  const record = (attrs: string, fields = `<input type="hidden" name="id" value="{{ID}}">`, form = "") => (id: string) =>
    `<form ${form}>${fields}<input type="file" name="photo" ${attrs}></form>`.replace(/{{ID}}/g, id);

  it.each([
    ["aria-label", record(`aria-label="Photo of {{ID}}"`)],
    ["aria-label, and the page says it in no other way", record(`aria-label="Photo of {{ID}}"`, "")],
    ["data-id", record(`data-id="{{ID}}"`, "")],
    ["required", (id: string) => record(id === "1" ? "required" : "")(id)],
    ["class, with a hidden field", record(`class="photo-{{ID}}"`)],
    ["class, with a value of the button", record(`class="photo-{{ID}}"`, `<button name="save" value="{{ID}}">Save</button>`)],
    ["class, with a data attribute of the button", record(`class="photo-{{ID}}"`, `<button name="save" data-id="{{ID}}">Save</button>`)],
    ["class, with the action of the form", record(`class="photo-{{ID}}"`, "", `action="/photos/{{ID}}"`)],
    ["class, with a hidden field outside the form", (id: string) =>
      record(`class="photo-${id}"`, "", `id="f"`)(id) + `<input type="hidden" form="f" name="id" value="${id}">`],
  ])("does not give the file to a different record that changes %s", (_, page) => {
    client.updateDOM(wrapper, { s: [`<div>`, `</div>`], 0: page("1") });
    choose(input(), "one.txt");
    client.updateDOM(wrapper, { 0: page("2") });
    expect(shows(`<div>${page("2")}</div>`)).toBe(true);
    expect(chosen(input())).toBe("");
  });

  it("does not give the file to the next row of a list without keys", () => {
    const row = (who: string) => `<li><form><input type="hidden" name="who" value="${who}"><input type="file" name="photo" aria-label="Photo of ${who}"></form></li>`;
    client.updateDOM(wrapper, { s: [`<ul>`, `</ul>`], 0: row("Ann") + row("Bob") });
    choose(input(), "ann.txt");
    client.updateDOM(wrapper, { 0: row("Bob") });
    expect(wrapper.querySelectorAll("li").length).toBe(1);
    expect(chosen(input())).toBe("");
  });

  it("keeps the file when only a different form of the page gets a new record", () => {
    client.updateDOM(wrapper, {
      s: [`<form><input type="hidden" name="id" value="`, `"></form><form><input type="file" name="photo" class="`, `"></form>`],
      0: "1",
      1: "",
    });
    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: "2" });
    expect(chosen(input())).toBe("a.txt");
  });

  it("empties the input when its class changes and a different form gets a new record, until M5f", () => {
    client.updateDOM(wrapper, {
      s: [`<form><input type="hidden" name="id" value="`, `"></form><form><input type="file" name="photo" class="`, `"></form>`],
      0: "1",
      1: "",
    });
    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: "2", 1: "bad" });
    expect(input().className).toBe("bad");
    expect(chosen(input())).toBe("");
  });

  it("empties the input of a keyed row when its class changes, until M5f", () => {
    client.updateDOM(wrapper, {
      s: [`<form id="f"><input type="hidden" name="id" value="7"><ul>`, `</ul></form>`],
      0: {
        d: [{ 0: "r1", 1: "" }],
        s: [`<li data-key="`, `"><input type="file" name="photo" class="`, `"><button name="remove">x</button></li>`],
        m: { idKey: "0" },
      },
    } as any);
    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: [["u", "r1", { 1: "bad" }]] } as any);
    expect(input().className).toBe("bad");
    expect(chosen(input())).toBe("");
  });

  it.each([`name="photo"`, `lvt-upload="photo"`])("does not keep the file of a row whose form gets a hidden field: %s", (attrs) => {
    client.updateDOM(wrapper, {
      s: [`<ul>`, `</ul>`],
      0: {
        d: [{ 0: "r1", 1: "", 2: "" }],
        s: [`<li data-key="`, `"><form>`, `<input type="file" ${attrs} class="`, `"></form></li>`],
        m: { idKey: "0" },
      },
    } as any);
    choose(input(), "a.txt");
    const hidden = `<input type="hidden" name="id" value="2">`;
    client.updateDOM(wrapper, { 0: [["u", "r1", { 1: { s: [hidden] }, 2: "bad" }]] } as any);
    expect(wrapper.querySelector("[type=hidden]")).not.toBeNull();
    expect(input().className).toBe("bad");
    expect(chosen(input())).toBe("");
  });

  describe.each([
    ["with a name", `name="photo"`, ""],
    ["with lvt-upload and no name, and an image comes in front", `lvt-upload="doc"`, "<img>"],
  ])("a keyed field in a form that changes to a different record, %s", (_, attrs, image) => {
    const id = `<form id="f"><input type="hidden" name="id" value="`;

    it("does not keep the file", () => {
      client.updateDOM(wrapper, {
        s: [id, `"><div data-key="photo">`, `<input type="file" ${attrs} class="`, `"></div></form>`],
        0: "1",
        1: "",
        2: "bad",
      });
      choose(input(), "one.txt");
      client.updateDOM(wrapper, { 0: "2", 1: image, 2: "" });
      expect(chosen(input())).toBe("");
    });

    it("does not keep the file in a row of a list", () => {
      client.updateDOM(wrapper, {
        s: [id, `"><ul>`, `</ul></form>`],
        0: "1",
        1: {
          d: [{ 0: "photo", 1: "", 2: "bad" }],
          s: [`<li data-key="`, `">`, `<input type="file" ${attrs} class="`, `"><button name="remove">x</button></li>`],
          m: { idKey: "0" },
        },
      } as any);
      choose(input(), "one.txt");
      client.updateDOM(wrapper, { 0: "2", 1: [["u", "photo", { 1: image, 2: "" }]] } as any);
      expect(wrapper.querySelector("[type=hidden]")!.getAttribute("value")).toBe("2");
      expect(input().className).toBe("");
      expect(chosen(input())).toBe("");
    });
  });

  it("copies no typed text into a file input that takes the place of the field", () => {
    client.updateDOM(wrapper, { s: [`<form><input type="`, `" name="photo"><p>`, `</p></form>`], 0: "url", 1: "1" });
    input("[name=photo]").value = "https://example.com/a.png";
    client.updateDOM(wrapper, { 0: "file", 1: "2" });
    expect(input("[name=photo]").type).toBe("file");
    expect(wrapper.querySelector("p")!.textContent).toBe("2");
  });

  it("does not give the file to the next form when its own goes", () => {
    const form = (id: string) => ({ s: [`<form id="${id}"><input type="file" name="photo" class="`, `"></form>`], 0: id });
    client.updateDOM(wrapper, { s: [`<div>`, ``, `</div>`], 0: form("one"), 1: form("two") } as any);
    choose(input("#one [type=file]"), "one.txt");
    client.updateDOM(wrapper, { 0: "" });
    expect(wrapper.querySelectorAll("form").length).toBe(1);
    expect(chosen(input("#two [type=file]"))).toBe("");
  });

  it.each(["old", "new"])("empties the input after a success: class %s", (look) => {
    client.updateDOM(wrapper, {
      s: [`<div>`, `<form name="add"><input type="file" name="doc" class="`, `"><button name="add">Add</button></form></div>`],
      0: "",
      1: "old",
    });
    choose(input(), "a.txt");
    (client as any).formLifecycleManager.setActiveSubmission(wrapper.querySelector("form"), null, null);

    client.updateDOM(wrapper, { 0: { s: [`<p class="flash">Added</p>`] }, 1: look }, { success: true, errors: {} } as any);
    expect(wrapper.querySelector(".flash")).not.toBeNull();
    expect(input().className).toBe(look);
    expect(chosen(input())).toBe("");
  });

  it("empties the input after a success that puts it into a new form", () => {
    const form = `<form name="add"><input type="file" name="doc"><button name="add">Add</button></form>`;
    client.updateDOM(wrapper, { s: [`<main>`, `</main>`], 0: `<div>${form}</div>` });
    const [before, field] = [wrapper.querySelector("form"), input()];
    choose(field, "a.txt");
    (client as any).formLifecycleManager.setActiveSubmission(before, null, null);

    client.updateDOM(wrapper, { 0: `<section>${form}</section>` }, { success: true, errors: {} } as any);
    expect(wrapper.querySelector("form")).not.toBe(before);
    expect(input()).toBe(field);
    expect(chosen(field)).toBe("");
  });
});

describe("an input with lvt-upload and no name", () => {
  const upload = `<input type="file" lvt-upload="doc">`;

  it.each([
    ["in the form", [`<form>`, `${upload}</form>`]],
    ["in front of the form", [`<div>`, `<form>${upload}</form></div>`]],
    ["in front of the fields", [`<form>`, `<div><input name="title"></div><div>${upload}</div></form>`]],
  ])("is empty when an error text comes and goes %s, until M5f", (_, statics) => {
    client.updateDOM(wrapper, { s: statics, 0: "" });
    choose(input(), "a.txt");

    client.updateDOM(wrapper, { 0: { s: [`<div class="error">no</div>`] } });
    expect(wrapper.querySelector(".error")).not.toBeNull();
    expect(chosen(input())).toBe("");

    client.updateDOM(wrapper, { 0: "" });
    expect(wrapper.querySelectorAll("[type=file]").length).toBe(1);
    expect(chosen(input())).toBe("");
  });

  it("is empty when an error text comes in its row, and the other rows keep their files, until M5f", () => {
    client.updateDOM(wrapper, {
      s: [`<form id="f"><ul>`, `</ul></form>`],
      0: {
        d: [{ 0: "r1", 1: "" }, { 0: "r2", 1: "" }],
        s: [`<li data-key="`, `">`, `${upload}</li>`],
        m: { idKey: "0" },
      },
    } as any);
    choose(input(`[data-key="r1"] [type=file]`), "one.txt");
    choose(input(`[data-key="r2"] [type=file]`), "two.txt");
    client.updateDOM(wrapper, { 0: [["u", "r1", { 1: { s: [`<p>no</p>`] } }]] } as any);
    expect(wrapper.querySelectorAll("p").length).toBe(1);
    expect(chosen(input(`[data-key="r1"] [type=file]`))).toBe("");
    expect(chosen(input(`[data-key="r2"] [type=file]`))).toBe("two.txt");
  });

  const forms = (attr: string) => ({
    one: { s: [`<form ${attr}="one">`, `<input type="file" lvt-upload="doc"></form>`], 0: "" },
    two: { s: [`<form ${attr}="two">`, `<input type="file" lvt-upload="doc"></form>`], 0: "" },
  });
  const error = { s: [`<p>no</p>`] };

  describe.each(["id", "name"])("in two forms with a different %s", (attr) => {
    const { one, two } = forms(attr);
    const inForm = (form: string) => input(`[${attr}=${form}] [type=file]`);

    beforeEach(() => {
      client.updateDOM(wrapper, { s: [`<div>`, ``, `</div>`], 0: one, 1: two } as any);
      choose(inForm("one"), "one.txt");
      choose(inForm("two"), "two.txt");
    });

    it.each(["one", "two"])("is empty when an error comes in form %s, and the other form keeps its file, until M5f", (form) => {
      client.updateDOM(wrapper, { [form === "one" ? 0 : 1]: { 0: error } } as any);
      expect(wrapper.querySelectorAll("p").length).toBe(1);
      expect([chosen(inForm("one")), chosen(inForm("two"))]).toEqual(form === "one" ? ["", "two.txt"] : ["one.txt", ""]);
    });

    it("does not go to the second form when the first form goes", () => {
      client.updateDOM(wrapper, { 0: "" });
      expect(wrapper.querySelectorAll("[type=file]").length).toBe(1);
      expect(chosen(inForm("two"))).toBe("two.txt");
    });
  });

  it.each([
    ["is empty in", "id", "with an error", error, ""],
    ["is empty in", "name", "with an error", error, ""],
    ["goes, a fault until M5f, to", "id", "", "", "one.txt"],
    ["goes, a fault until M5f, to", "name", "", "", "one.txt"],
  ])("%s a form with a different %s that comes in its place %s", (_, attr, _error, text, file) => {
    const { one, two } = forms(attr);
    client.updateDOM(wrapper, { s: [`<div>`, `</div>`], 0: one } as any);
    choose(input(), "one.txt");
    client.updateDOM(wrapper, { 0: { ...two, 0: text } } as any);
    expect(wrapper.querySelector(`[${attr}=two]`)).not.toBeNull();
    expect(wrapper.querySelectorAll("[type=file]").length).toBe(1);
    expect(chosen(input())).toBe(file);
  });

  it.each([
    ["other buttons and a hidden field", `<form>${upload}<button name="add"></button></form>`,
      `<form><input type="hidden" name="id" value="7">${upload}<button name="edit"></button></form>`],
    ["a different parent", `<div><form>${upload}<button name="add"></button></form></div>`,
      `<section><form>${upload}<button name="edit"></button></form></section>`],
    ["a different action", `<form action="/1">${upload}</form>`, `<form action="/2"><p></p>${upload}</form>`],
    ["a different record and an image in front", `<form><input type="hidden" name="id" value="1">${upload}</form>`,
      `<form><input type="hidden" name="id" value="2"><img>${upload}</form>`],
    ["the same id, a different record and an image in front",
      `<form id="f"><input type="hidden" name="id" value="1">${upload}</form>`,
      `<form id="f"><input type="hidden" name="id" value="2"><img>${upload}</form>`],
  ])("does not go to a form with %s", (_, one, two) => {
    client.updateDOM(wrapper, { s: [`<main>`, `</main>`], 0: one });
    choose(input(), "one.txt");
    client.updateDOM(wrapper, { 0: two });
    expect(shows(`<main>${two}</main>`)).toBe(true);
    expect(chosen(input())).toBe("");
  });

  it("keeps its file when only a hidden field changes, such as a token", () => {
    client.updateDOM(wrapper, { s: [`<form><input type="hidden" name="token" value="`, `">${upload}</form>`], 0: "a" });
    const before = input();
    choose(before, "a.txt");
    client.updateDOM(wrapper, { 0: "b" });
    expect(input()).toBe(before);
    expect(chosen(input())).toBe("a.txt");
  });

  describe.each([
    ["in a form", `<form id="outer"><div class="target"></div></form>`, `name="photo"`],
    ["that is a form", `<form id="f" class="target"></form>`, `name="photo"`],
    ["that is a form with data-lvt-id", `<form id="f" class="target" data-lvt-id="x"></form>`, `name="photo"`],
    ["with a data-key", `<div class="target" data-key="k"></div>`, `lvt-upload="doc"`],
  ])("in a target of updateDOM %s", (_, page, attrs) => {
    let target: Element;
    beforeEach(() => {
      wrapper.removeAttribute("data-lvt-id");
      wrapper.innerHTML = page;
      target = wrapper.querySelector(".target")!;
    });

    it("keeps its file when a text beside it changes, and is empty when a text comes, until M5f", () => {
      client.updateDOM(target, { s: [`<p>`, `</p>`, upload], 0: "1", 1: "" });
      const before = input();
      choose(before, "a.txt");
      client.updateDOM(target, { 0: "2" });
      expect(input()).toBe(before);
      expect(chosen(input())).toBe("a.txt");
      client.updateDOM(target, { 1: { s: [`<p>no</p>`] } });
      expect(wrapper.querySelectorAll("p").length).toBe(2);
      expect(chosen(input())).toBe("");
    });

    it("empties an input whose class changes, until M5f", () => {
      client.updateDOM(target, { s: [`<input type="file" ${attrs} class="`, `">`], 0: "" });
      choose(input(), "a.txt");
      client.updateDOM(target, { 0: "bad" });
      expect(input().className).toBe("bad");
      expect(chosen(input())).toBe("");
    });
  });

  it.each([
    ["with a data-key", `<div class="target" data-key="k"></div>`],
    ["in a keyed element", `<div data-key="k"><div class="target"></div></div>`],
  ])("a named input keeps its file when a text beside it changes in a target of updateDOM %s", (_, page) => {
    wrapper.removeAttribute("data-lvt-id");
    wrapper.innerHTML = page;
    const target = wrapper.querySelector(".target")!;
    client.updateDOM(target, { s: [`<form><input type="file" name="photo"><i>`, `</i></form>`], 0: "1" });
    choose(input(), "a.txt");
    client.updateDOM(target, { 0: "2" });
    expect(wrapper.querySelector("i")!.textContent).toBe("2");
    expect(chosen(input())).toBe("a.txt");
  });

  it("does not mix the files of two forms that nothing tells apart", () => {
    const form = { s: [`<form>`, `${upload}</form>`], 0: "" };
    client.updateDOM(wrapper, { s: [`<div>`, ``, `</div>`], 0: form, 1: form } as any);
    const [one, two] = Array.from(wrapper.querySelectorAll<HTMLInputElement>("[type=file]"));
    choose(one, "one.txt");
    choose(two, "two.txt");
    client.updateDOM(wrapper, { 0: { 0: error } } as any);
    const after = Array.from(wrapper.querySelectorAll("[type=file]"), chosen);
    expect(["", "one.txt"]).toContain(after[0]);
    expect(after[1]).toBe("two.txt");
  });

  it("is empty when an error comes, and an input whose name is the same word keeps its text, until M5f", () => {
    client.updateDOM(wrapper, { s: [`<form>`, `<input name="doc">${upload}</form>`], 0: "" });
    input("[name=doc]").value = "typed";
    choose(input(), "a.txt");
    client.updateDOM(wrapper, { 0: error });
    expect(input("[name=doc]").value).toBe("typed");
    expect(chosen(input())).toBe("");
  });
});
