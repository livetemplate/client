/**
 * The framework's submit lock must survive morphdom (#149).
 *
 * While a request is in flight the client locks the form: `disabled` on its controls, `aria-busy`
 * on the form. The server never emits that lock, so any render landing mid-request used to strip
 * it — the controls re-enabled under the user and the form could be submitted twice.
 *
 * These tests drive the REAL pipeline: the lock (`FormDisabler`, `FormLifecycleManager`, or the
 * delegated submit handler) followed by `client.updateDOM`, which runs a real morph.
 *
 * Semantics under test: the lock holds until the client releases it, and release restores what
 * the server last rendered.
 */

import { LiveTemplateClient } from "../livetemplate-client";
import { FormDisabler } from "../dom/form-disabler";
import { FormLifecycleManager } from "../state/form-lifecycle-manager";
import { holdAttr, releaseAttr } from "../dom/client-owned-state";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

describe("submit lock survives morphdom", () => {
  let client: LiveTemplateClient;
  let wrapper: HTMLElement;

  /** A form whose controls the server can disable one by one, plus an unrelated sibling. */
  const statics = (opts: { disabledInput?: boolean } = {}) => [
    `<form id="f"><fieldset>` +
      `<input name="title"${opts.disabledInput ? " disabled" : ""}>` +
      `<input type="checkbox" name="done">` +
      `<textarea name="notes"></textarea>` +
      `<select name="kind"><option>a</option></select>` +
      `<button type="submit" lvt-form:disable-with="Saving...">Save</button>` +
      `</fieldset></form><span class="sib">`,
    `</span>`,
  ];

  const controls = (): Control[] =>
    Array.from(wrapper.querySelectorAll<Control>("input, textarea, select, button"));
  const form = () => wrapper.querySelector("form") as HTMLFormElement;
  const fieldset = () => wrapper.querySelector("fieldset") as HTMLFieldSetElement;
  const button = () => wrapper.querySelector("button") as HTMLButtonElement;
  const titleInput = () => wrapper.querySelector('input[name="title"]') as HTMLInputElement;
  const sibling = () => wrapper.querySelector(".sib")!.textContent;

  beforeEach(() => {
    client = new LiveTemplateClient();
    document.body.replaceChildren();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-submit-lock");
    document.body.appendChild(wrapper);
    client.updateDOM(wrapper, { s: statics(), 0: "a" });
  });

  describe("FormDisabler", () => {
    it("keeps every control disabled across a mid-lock render (the #149 repro)", () => {
      const before = controls();
      expect(before).toHaveLength(5);
      new FormDisabler().disable(wrapper);

      client.updateDOM(wrapper, { 0: "b" }); // an unrelated render; the server emits no `disabled`

      const after = controls();
      after.forEach((control, i) => {
        expect(control).toBe(before[i]); // morphdom reused the node
        expect(control.disabled).toBe(true);
      });
      expect(sibling()).toBe("b"); // and the real update landed
    });

    it("re-enables on enable(), and a later render leaves the controls enabled", () => {
      const disabler = new FormDisabler();
      disabler.disable(wrapper);
      client.updateDOM(wrapper, { 0: "b" });

      disabler.enable(wrapper);
      controls().forEach((control) => expect(control.disabled).toBe(false));

      client.updateDOM(wrapper, { 0: "c" });
      controls().forEach((control) => expect(control.disabled).toBe(false));
      expect(sibling()).toBe("c");
    });

    it("keeps a disabled the server emitted during the lock, after release and after the next render", () => {
      const disabler = new FormDisabler();
      disabler.disable(wrapper);

      // Mid-lock, the server decides the title input is disabled.
      client.updateDOM(wrapper, { s: statics({ disabledInput: true }), 0: "b" });
      disabler.enable(wrapper);

      expect(titleInput().disabled).toBe(true); // the server's value, not a blanket enable
      expect(button().disabled).toBe(false);

      client.updateDOM(wrapper, { 0: "c" });
      expect(titleInput().disabled).toBe(true);
      expect(button().disabled).toBe(false);
    });

    it("restores a control the server had disabled before the lock", () => {
      client.updateDOM(wrapper, { s: statics({ disabledInput: true }), 0: "b" });
      const disabler = new FormDisabler();
      disabler.disable(wrapper);
      disabler.enable(wrapper);

      expect(titleInput().disabled).toBe(true);
      expect(button().disabled).toBe(false);
    });
  });

  describe("FormLifecycleManager", () => {
    it("keeps aria-busy and the disabled fieldset across a mid-submit render", () => {
      const manager = new FormLifecycleManager();
      manager.setActiveSubmission(form(), null, null);
      expect(form().getAttribute("aria-busy")).toBe("true");
      expect(fieldset().disabled).toBe(true);

      client.updateDOM(wrapper, { 0: "b" });

      expect(form().getAttribute("aria-busy")).toBe("true");
      expect(fieldset().disabled).toBe(true);
      expect(sibling()).toBe("b");
    });

    it("unlocks on the response, and a later render leaves the form unlocked", () => {
      const manager = new FormLifecycleManager();
      manager.setActiveSubmission(form(), null, null);
      client.updateDOM(wrapper, { 0: "b" });

      manager.handleResponse({ success: false } as any);
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(fieldset().disabled).toBe(false);

      client.updateDOM(wrapper, { 0: "c" });
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(fieldset().disabled).toBe(false);
      controls().forEach((control) => expect(control.disabled).toBe(false));
    });

    it("unlocks on reset()", () => {
      const manager = new FormLifecycleManager();
      manager.setActiveSubmission(form(), null, null);
      client.updateDOM(wrapper, { 0: "b" });

      manager.reset();

      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(fieldset().disabled).toBe(false);
    });
  });

  describe("a second submission while the first is in flight", () => {
    it("leaves the first form locked until its own reply, and not for good", () => {
      const other = document.createElement("form");
      other.appendChild(document.createElement("fieldset"));
      document.body.appendChild(other);

      const manager = new FormLifecycleManager();
      const first = manager.setActiveSubmission(form(), null, null);
      manager.setActiveSubmission(other, null, null);
      expect([form(), other].map((f) => f.getAttribute("aria-busy"))).toEqual(["true", "true"]);
      expect(fieldset().disabled).toBe(true);

      manager.handleResponse({ success: false } as any, first);
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(fieldset().disabled).toBe(false);
      expect(other.getAttribute("aria-busy")).toBe("true");

      client.updateDOM(wrapper, { 0: "b" });
      expect(fieldset().disabled).toBe(false); // no stale hold re-applied by the render
    });
  });

  it("a reply without a known action opens the form that waits longest", () => {
    const other = document.createElement("form");
    document.body.appendChild(other);
    const manager = new FormLifecycleManager();
    manager.setActiveSubmission(form(), null, null);
    manager.setActiveSubmission(other, null, null);
    const busy = () => [form(), other].map((f) => f.hasAttribute("aria-busy"));

    manager.handleResponse({ success: true } as any);
    expect(busy()).toEqual([false, true]);
    manager.handleResponse({ success: true } as any);
    expect(busy()).toEqual([false, false]);
  });

  describe("lvt-form:disable-with button", () => {
    it("stays disabled across a mid-submit render and re-enables on the response", () => {
      // The delegated submit handler holds the button, then calls setActiveSubmission. This
      // test stands in for the handler; tests/event-delegation.test.ts covers the handler itself.
      const manager = new FormLifecycleManager();
      const submit = button();
      holdAttr(submit, "disabled", "");
      manager.setActiveSubmission(form(), submit, "Save");

      client.updateDOM(wrapper, { 0: "b" });
      expect(button()).toBe(submit);
      expect(submit.disabled).toBe(true);

      manager.handleResponse({ success: false } as any);
      expect(submit.disabled).toBe(false);
      expect(submit.textContent).toBe("Save");

      client.updateDOM(wrapper, { 0: "c" });
      expect(submit.disabled).toBe(false);
    });
  });

  describe("the same disable-with button submitted again", () => {
    it("keeps the button locked and restores its first label", () => {
      const manager = new FormLifecycleManager();
      const submit = button();
      // What the delegated submit handler does on each submit: read the label, hold the
      // button, relabel it, then call setActiveSubmission.
      const submitOnce = () => {
        const original = submit.textContent;
        holdAttr(submit, "disabled", "");
        submit.textContent = "Saving...";
        manager.setActiveSubmission(form(), submit, original);
      };

      submitOnce();
      submitOnce(); // e.g. form.requestSubmit() while the first is still in flight

      expect(submit.disabled).toBe(true);
      expect(submit.textContent).toBe("Saving...");
      expect(fieldset().disabled).toBe(true);

      client.updateDOM(wrapper, { 0: "b" });
      expect(submit.disabled).toBe(true);

      manager.handleResponse({ success: false } as any);
      expect(submit.disabled).toBe(false);
      expect(submit.textContent).toBe("Save"); // not the disable-with label
    });
  });

  describe("the socket drops mid-submit", () => {
    it("unlocks the form, and a later render leaves it unlocked", () => {
      const manager = new FormLifecycleManager();
      const submit = button();
      holdAttr(submit, "disabled", "");
      submit.textContent = "Saving...";
      manager.setActiveSubmission(form(), submit, "Save");

      // Exactly what the client dispatches from its onDisconnected callback.
      wrapper.dispatchEvent(new Event("lvt:disconnected"));

      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(fieldset().disabled).toBe(false);
      expect(submit.disabled).toBe(false);
      expect(submit.textContent).toBe("Save");

      client.updateDOM(wrapper, { 0: "b" }); // the render after the reconnect
      expect(fieldset().disabled).toBe(false);
      controls().forEach((control) => expect(control.disabled).toBe(false));
    });

    it("ignores another wrapper's disconnect", () => {
      const otherWrapper = document.createElement("div");
      document.body.appendChild(otherWrapper);
      const manager = new FormLifecycleManager();
      manager.setActiveSubmission(form(), null, null);

      otherWrapper.dispatchEvent(new Event("lvt:disconnected"));

      expect(form().getAttribute("aria-busy")).toBe("true");
      expect(fieldset().disabled).toBe(true);
    });

    it("stops listening once the submission ends", () => {
      const manager = new FormLifecycleManager();
      const remove = jest.spyOn(document, "removeEventListener");
      manager.setActiveSubmission(form(), null, null);
      manager.handleResponse({ success: false } as any);

      expect(remove).toHaveBeenCalledWith("lvt:disconnected", expect.any(Function), true);
      remove.mockRestore();
    });
  });

  describe("without a lock", () => {
    it("lets a server-emitted disabled reach the live control, and lets the server remove it", () => {
      client.updateDOM(wrapper, { s: statics({ disabledInput: true }), 0: "b" });
      expect(titleInput().disabled).toBe(true);

      client.updateDOM(wrapper, { s: statics(), 0: "c" });
      expect(titleInput().disabled).toBe(false);
    });

    it("releaseAttr reports false and changes nothing on an element with no hold", () => {
      client.updateDOM(wrapper, { s: statics({ disabledInput: true }), 0: "b" });
      expect(releaseAttr(titleInput(), "disabled")).toBe(false);
      expect(titleInput().disabled).toBe(true);
    });
  });
});

describe("submit lock on a form that the render rebuilds", () => {
  it("unlocks a keyed fieldset that moved into the new form", () => {
    const client = new LiveTemplateClient();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-rebuilt-form");
    document.body.replaceChildren(wrapper);
    // The save's message comes in above the form and shifts what follows it, so
    // morphdom builds a new form and moves the keyed fieldset into it.
    const statics = [
      `<main>`,
      `<div class="top"><h1>Settings</h1></div>` +
        `<div class="cards"><details><form><fieldset data-key="mon"><input name="from" value="`,
      `"></fieldset><button name="save">Save</button></form></details></div></main>`,
    ];
    client.updateDOM(wrapper, { s: statics, 0: "", 1: "08:00" } as any);
    const locked = wrapper.querySelector("form");
    const manager = new FormLifecycleManager();
    manager.setActiveSubmission(locked, null, null);
    expect(wrapper.querySelector("fieldset")!.disabled).toBe(true);

    client.updateDOM(wrapper, { 0: `<output>Saved</output>`, 1: "09:00" } as any);
    expect(wrapper.querySelector("form")).not.toBe(locked); // else this test shows nothing
    manager.handleResponse({ success: true, errors: {} });

    expect(wrapper.querySelector("fieldset")!.disabled).toBe(false);
    client.updateDOM(wrapper, { 1: "10:00" } as any);
    expect(wrapper.querySelector("fieldset")!.disabled).toBe(false);
  });
});
