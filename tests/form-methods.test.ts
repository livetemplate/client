import { formElements, resetForm } from "../dom/form-methods";
import { LiveTemplateClient } from "../livetemplate-client";

// Browsers expose a named control as a form property, shadowing the form's
// own member of that name. jsdom does not, so each test shadows explicitly.
describe("form methods ignore controls that shadow them", () => {
  const form = (html: string) => {
    document.body.innerHTML = `<form>${html}</form>`;
    return document.querySelector("form") as HTMLFormElement;
  };

  it("resetForm resets past a control named reset", () => {
    const f = form(`<input name="title"><button name="reset">Reset</button>`);
    Object.defineProperty(f, "reset", { value: f.querySelector('[name="reset"]') });
    (f.querySelector("input") as HTMLInputElement).value = "typed";
    resetForm(f);
    expect((f.querySelector("input") as HTMLInputElement).value).toBe("");
  });

  it("formElements lists the controls past a control named elements", () => {
    const f = form(`<input name="elements"><input name="title">`);
    Object.defineProperty(f, "elements", { value: f.querySelector('[name="elements"]') });
    expect(Array.from(formElements(f)).map((el) => (el as HTMLInputElement).name)).toEqual(["elements", "title"]);
  });

  // The field and its form are then the parent of each other, so a walk up the page has no end.
  // The e2e tests of lvt have parentElement, because closest() of jsdom reads it too.
  it("an update ends for a list in a form with a control named parentNode", () => {
    document.body.innerHTML = `<div data-lvt-id="w"></div>`;
    const wrapper = document.querySelector<HTMLElement>("[data-lvt-id]")!;
    const client = new LiveTemplateClient();
    const row = (key: string, text: string) => ({ 0: key, 1: text, _k: key });
    client.updateDOM(wrapper, {
      s: [`<form><input name="parentNode"><p>`, `</p><ul>`, `</ul></form>`],
      0: "one",
      1: { s: [`<li data-key="`, `">`, `</li>`], d: [row("a", "A"), row("b", "B")] },
    });
    Object.defineProperty(document.querySelector("form")!, "parentNode", { value: document.querySelector("input") });
    client.updateDOM(wrapper, { 1: [["u", "a", { 1: "A2" }]] });
    client.updateDOM(wrapper, { 0: "two", 1: [["u", "b", { 1: "B2" }]] });
    expect(wrapper.querySelector("p")!.textContent).toBe("two");
    expect(Array.from(wrapper.querySelectorAll("li"), (li) => li.textContent)).toEqual(["A2", "B2"]);
  });
});
