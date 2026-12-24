import { FormDisabler } from "../dom/form-disabler";

describe("FormDisabler", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("disables and re-enables all controls within the wrapper", () => {
    const wrapper = document.createElement("div");

    const form = document.createElement("form");
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const button = document.createElement("button");

    form.appendChild(input);
    form.appendChild(textarea);
    form.appendChild(select);
    form.appendChild(button);
    wrapper.appendChild(form);
    document.body.appendChild(wrapper);

    const disabler = new FormDisabler();
    disabler.disable(wrapper);

    [input, textarea, select, button].forEach((element) => {
      expect(element.disabled).toBe(true);
    });

    disabler.enable(wrapper);

    [input, textarea, select, button].forEach((element) => {
      expect(element.disabled).toBe(false);
    });
  });

  it("opens its own locks in a form that the server shows as busy, and no other lock", () => {
    document.body.innerHTML = `<div><form aria-busy="true"><input><button>Save</button></form></div>`;
    const wrapper = document.body.firstElementChild!;
    const input = wrapper.querySelector("input")!;
    const button = wrapper.querySelector("button")!;

    const disabler = new FormDisabler();
    disabler.disable(wrapper);
    disabler.enable(wrapper);
    expect([input.disabled, button.disabled]).toEqual([false, false]);

    button.disabled = true;
    disabler.enable(wrapper);
    expect(button.disabled).toBe(true);
  });
});
