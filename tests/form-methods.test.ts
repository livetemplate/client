import { formElements, resetForm } from "../dom/form-methods";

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
});
