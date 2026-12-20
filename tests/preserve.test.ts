/**
 * lvt-ignore / lvt-ignore-attrs attribute tests.
 *
 * lvt-ignore tells the morphdom diff engine "skip this element entirely".
 * lvt-ignore-attrs skips attribute diffing but still diffs children.
 *
 * Both are checked on fromEl (the live DOM), so they're usable by both
 * server templates and client JS. Use data-lvt-force-update to bypass.
 *
 * Equivalent attributes in other frameworks:
 *   - Phoenix LiveView: phx-update="ignore"
 *   - Hotwire Turbo:    data-turbo-permanent
 */

import { LiveTemplateClient } from "../livetemplate-client";

describe("lvt-ignore and lvt-ignore-attrs", () => {
  let client: LiveTemplateClient;
  let wrapper: HTMLElement;

  beforeEach(() => {
    client = new LiveTemplateClient();

    // Minimal LiveTemplate-style wrapper the updateDOM path expects.
    // Built via createElement so no innerHTML is needed in the test setup.
    document.body.replaceChildren();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "test-preserve");
    document.body.appendChild(wrapper);
  });

  it("preserves an element's open attribute across updates", () => {
    const initialTree = {
      s: [
        `<details lvt-ignore class="picker"><summary>Sessions</summary><div class="list">`,
        `</div></details>`,
      ],
      0: "one two",
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);

    // Simulate the user tapping the summary to expand the details.
    details.setAttribute("open", "");
    expect(details.open).toBe(true);

    // Apply an update that does NOT contain the open attribute. Without
    // lvt-ignore, morphdom would diff the incoming <details> against
    // the DOM and remove the open attribute to match the server.
    const updateTree = { 0: "one two three" };
    client.updateDOM(wrapper, updateTree);

    const detailsAfter = wrapper.querySelector(
      "details"
    ) as HTMLDetailsElement;
    expect(detailsAfter).not.toBeNull();
    expect(detailsAfter.open).toBe(true);
  });

  it("does not preserve elements without lvt-ignore (control)", () => {
    // Same shape, no lvt-ignore. Verify the open state IS clobbered
    // here — confirming the preservation guarantee in the test above
    // is actually doing work and not just always passing.
    const initialTree = {
      s: [
        `<details class="picker"><summary>Sessions</summary><div class="list">`,
        `</div></details>`,
      ],
      0: "one two",
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    details.setAttribute("open", "");
    expect(details.open).toBe(true);

    const updateTree = { 0: "one two three" };
    client.updateDOM(wrapper, updateTree);

    const detailsAfter = wrapper.querySelector(
      "details"
    ) as HTMLDetailsElement;
    // Without lvt-ignore, morphdom diff removes the user's open attr.
    expect(detailsAfter.open).toBe(false);
  });

  it("lvt-ignore-attrs keeps own attributes but still diffs children", () => {
    // This is the subtler "collapsible picker" case: the <details>
    // element's `open` attribute is user-toggled and must survive
    // server updates, but the <a> cards inside ARE server-authored
    // and their state (e.g. the `current` class marker for the
    // selected item) must reflect the latest tree.
    const initialTree = {
      s: [
        `<details lvt-ignore-attrs class="picker"><summary>Pick</summary>`,
        `</details>`,
      ],
      0: `<a class="card">one</a><a class="card">two</a>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);

    // User opens the picker.
    details.setAttribute("open", "");
    expect(details.open).toBe(true);

    // Server pushes an update where "two" is now the current card.
    const updateTree = {
      0: `<a class="card">one</a><a class="card current">two</a>`,
    };
    client.updateDOM(wrapper, updateTree);

    const detailsAfter = wrapper.querySelector(
      "details"
    ) as HTMLDetailsElement;
    // User's open state preserved.
    expect(detailsAfter.open).toBe(true);
    // But the children DID update — the second card now has "current".
    const cards = wrapper.querySelectorAll("a.card");
    expect(cards.length).toBe(2);
    expect((cards[0] as HTMLElement).classList.contains("current")).toBe(false);
    expect((cards[1] as HTMLElement).classList.contains("current")).toBe(true);
  });

  it("lvt-ignore is sticky on fromEl — server omitting it alone does not resume diffing", () => {
    const initialTree = {
      s: [`<div lvt-ignore class="widget">`, `</div>`],
      0: "server-initial",
    };
    client.updateDOM(wrapper, initialTree);

    const widget = wrapper.querySelector(".widget") as HTMLElement;
    widget.textContent = "client-modified";

    // Server omits lvt-ignore, but fromEl still has it — element stays frozen.
    const removedTree = {
      s: [`<div class="widget">`, `</div>`],
      0: "server-updated",
    };
    client.updateDOM(wrapper, removedTree);

    const widgetStill = wrapper.querySelector(".widget") as HTMLElement;
    expect(widgetStill.textContent).toBe("client-modified");
    expect(widgetStill.hasAttribute("lvt-ignore")).toBe(true);

    // data-lvt-force-update bypasses the guard and lets morphdom diff.
    const forceTree = {
      s: [`<div data-lvt-force-update class="widget">`, `</div>`],
      0: "server-updated",
    };
    client.updateDOM(wrapper, forceTree);

    const widgetAfter = wrapper.querySelector(".widget") as HTMLElement;
    expect(widgetAfter.textContent).toBe("server-updated");
    expect(widgetAfter.hasAttribute("lvt-ignore")).toBe(false);
  });

  it("lvt-ignore-attrs is sticky — data-lvt-force-update needed to remove it", () => {
    const initialTree = {
      s: [
        `<details lvt-ignore-attrs class="picker"><summary>Pick</summary>`,
        `</details>`,
      ],
      0: `<a class="card">item</a>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(details.hasAttribute("lvt-ignore-attrs")).toBe(true);
    details.setAttribute("open", "");

    // Server omits lvt-ignore-attrs, but fromEl still has it — attrs preserved.
    const updateTree = {
      s: [
        `<details class="picker"><summary>Pick</summary>`,
        `</details>`,
      ],
      0: `<a class="card">item</a>`,
    };
    client.updateDOM(wrapper, updateTree);

    const detailsStill = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(detailsStill.hasAttribute("lvt-ignore-attrs")).toBe(true);
    expect(detailsStill.open).toBe(true);

    // data-lvt-force-update bypasses the guard.
    const forceTree = {
      s: [
        `<details data-lvt-force-update class="picker"><summary>Pick</summary>`,
        `</details>`,
      ],
      0: `<a class="card">item</a>`,
    };
    client.updateDOM(wrapper, forceTree);

    const detailsAfter = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(detailsAfter.hasAttribute("lvt-ignore-attrs")).toBe(false);
    expect(detailsAfter.open).toBe(false);
  });

  it("preserves checkbox checked state across morphdom updates", () => {
    const initialTree = {
      s: [
        `<form>`,
        `</form>`,
      ],
      0: `<label><input type="checkbox" class="cb" data-key="a" value="a"></label>` +
         `<label><input type="checkbox" class="cb" data-key="b" value="b"></label>`,
    };
    client.updateDOM(wrapper, initialTree);

    const checkboxes = wrapper.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes.length).toBe(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(false);

    // User checks the first checkbox.
    checkboxes[0].checked = true;

    // Server pushes a refresh (same HTML, no checked attribute).
    client.updateDOM(wrapper, initialTree);

    const afterUpdate = wrapper.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(afterUpdate[0].checked).toBe(true);
    expect(afterUpdate[1].checked).toBe(false);
  });

  it("server wins for a checkbox with an lvt-on:click handler", () => {
    // A checkbox whose toggle is routed to the server via lvt-on:click is
    // server-authoritative: the click is dispatched and the server echoes back
    // the new state. At morph time the live control's checked is still false
    // (the toggle is owned by the server, not local optimistic state), and the
    // server's re-render carries the checked attribute. Server must win without
    // needing an explicit data-lvt-force-update — issue tinkerdown#292.
    // Slot 1 is a co-rendered label that changes each push, so every update is
    // a real morphdom pass (an identical tree short-circuits in updateDOM).
    const uncheckedTree = {
      s: [`<div>`, ``, `</div>`],
      0: `<input type="checkbox" data-key="t1" lvt-on:click="Toggle">`,
      1: `<span>v1</span>`,
    };
    client.updateDOM(wrapper, uncheckedTree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cb.checked).toBe(false);

    // Server responds to the click with the toggled (checked) state.
    client.updateDOM(wrapper, {
      0: `<input type="checkbox" data-key="t1" lvt-on:click="Toggle" checked>`,
      1: `<span>v2</span>`,
    });
    expect(
      wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked
    ).toBe(true);

    // Inverse: the user optimistically unchecks it (live state now stale), but
    // the server's next render re-affirms checked. Server authority must win in
    // both directions — the local control never overrides the server value.
    wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = false;
    client.updateDOM(wrapper, {
      0: `<input type="checkbox" data-key="t1" lvt-on:click="Toggle" checked>`,
      1: `<span>v3</span>`,
    });
    expect(
      wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked
    ).toBe(true);
  });

  it("server wins for a radio with an lvt-on:click handler", () => {
    // The server-authoritative path also applies to radios. When every radio in
    // the group is server-bound, the server sends authoritative state for ALL of
    // them (here: r1 unchecked, r2 checked), which sidesteps the documented
    // mid-pass mutual-exclusion limitation.
    const uncheckedTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="radio" name="opt" data-key="r1" lvt-on:click="Pick" value="a">` +
         `<input type="radio" name="opt" data-key="r2" lvt-on:click="Pick" value="b">`,
    };
    client.updateDOM(wrapper, uncheckedTree);

    const radios = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios[0].checked).toBe(false);
    expect(radios[1].checked).toBe(false);

    const checkedTree = {
      0: `<input type="radio" name="opt" data-key="r1" lvt-on:click="Pick" value="a">` +
         `<input type="radio" name="opt" data-key="r2" lvt-on:click="Pick" value="b" checked>`,
    };
    client.updateDOM(wrapper, checkedTree);

    const after = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(after[0].checked).toBe(false);
    expect(after[1].checked).toBe(true);
  });

  // lvt-on:change controls keep the user's selection unless the server renders
  // a different checked value than last time. Each tree carries a label that
  // changes per push, so every update is a real morphdom pass (an identical
  // tree short-circuits in updateDOM).
  const changeRadios = (picked: "a" | "b", n: number, onForm = false) => {
    const h = onForm ? "" : ` lvt-on:change="SetView"`;
    return {
      s: [onForm ? `<form lvt-on:change="SetView">` : `<form>`, ``, `</form>`],
      0: `<input type="radio" name="view" data-key="va"${h} value="a"${picked === "a" ? " checked" : ""}>` +
         `<input type="radio" name="view" data-key="vb"${h} value="b"${picked === "b" ? " checked" : ""}>`,
      1: `<span>v${n}</span>`,
    };
  };

  it.each([
    ["on each radio", false],
    ["on the form", true],
  ])("server's own change reaches an lvt-on:change radio group (handler %s)", (_, onForm) => {
    // A keyboard shortcut or another control moves the server's choice with
    // no click on either radio.
    const radios = () => wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    client.updateDOM(wrapper, changeRadios("a", 1, onForm));
    expect(radios()[0].checked).toBe(true);

    client.updateDOM(wrapper, changeRadios("b", 2, onForm));
    expect(radios()[0].checked).toBe(false);
    expect(radios()[1].checked).toBe(true);

    client.updateDOM(wrapper, changeRadios("a", 3, onForm));
    expect(radios()[0].checked).toBe(true);
    expect(radios()[1].checked).toBe(false);
  });

  it("keeps the user's pick on an lvt-on:change control the server re-renders unchanged", () => {
    // The documented escape hatch: a change handler that doesn't render the
    // state (it only logs) leaves the user's selection alone.
    const tree = (on: boolean, n: number) => ({
      s: [`<form>`, ``, `</form>`],
      0: `<input type="checkbox" data-key="c1" lvt-on:change="Log"${on ? " checked" : ""}>`,
      1: `<span>v${n}</span>`,
    });
    const cb = () => wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    client.updateDOM(wrapper, tree(false, 1));

    cb().checked = true; // the user checks it; the server doesn't track it
    client.updateDOM(wrapper, tree(false, 2));
    expect(cb().checked).toBe(true);

    client.updateDOM(wrapper, tree(true, 3)); // the server now renders it on
    cb().checked = false; // the user unchecks it again
    client.updateDOM(wrapper, tree(true, 4)); // the server re-renders the same
    expect(cb().checked).toBe(false);
  });

  it("still preserves user state for a checkbox with NO server-bound handler", () => {
    // Control: a plain form checkbox (no lvt-on:click) keeps the user's
    // selection across a server refresh — the default must not regress.
    const tree = {
      s: [`<form>`, `</form>`],
      0: `<input type="checkbox" data-key="p1" value="a">`,
    };
    client.updateDOM(wrapper, tree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    cb.checked = true; // user checks it

    client.updateDOM(wrapper, tree); // server refresh, no checked attribute

    const cbAfter = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cbAfter.checked).toBe(true);
  });

  it("preserves radio button checked state across morphdom updates", () => {
    const initialTree = {
      s: [
        `<form>`,
        `</form>`,
      ],
      0: `<input type="radio" name="choice" data-key="x" value="x">` +
         `<input type="radio" name="choice" data-key="y" value="y">`,
    };
    client.updateDOM(wrapper, initialTree);

    const radios = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    radios[1].checked = true;

    client.updateDOM(wrapper, initialTree);

    const afterUpdate = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(afterUpdate[0].checked).toBe(false);
    expect(afterUpdate[1].checked).toBe(true);
  });

  it("preserves radio selection when server sends a different default", () => {
    const initialTree = {
      s: [
        `<form>`,
        `</form>`,
      ],
      0: `<input type="radio" name="opt" data-key="a" value="a">` +
         `<input type="radio" name="opt" data-key="b" value="b">`,
    };
    client.updateDOM(wrapper, initialTree);

    const radios = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    radios[1].checked = true;

    // Server sends update with radio A pre-checked via the checked attribute.
    const updateTree = {
      s: [
        `<form>`,
        `</form>`,
      ],
      0: `<input type="radio" name="opt" data-key="a" value="a" checked>` +
         `<input type="radio" name="opt" data-key="b" value="b">`,
    };
    client.updateDOM(wrapper, updateTree);

    const afterUpdate = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(afterUpdate[0].checked).toBe(false);
    expect(afterUpdate[1].checked).toBe(true);
  });

  // Plain controls, with no handler: the server's own change (another tab or
  // person saved) shows until the user has picked something else.
  const plain = (type: "checkbox" | "radio", on: string[], n: number) => ({
    s: [`<form>`, ``, `</form>`],
    0: ["a", "b", "c"]
      .map((v) => `<input type="${type}" name="${type === "radio" ? "opt" : v}" data-key="${v}" value="${v}"${on.includes(v) ? " checked" : ""}>`)
      .join(""),
    1: `<span>v${n}</span>`,
  });
  const inputs = () => Array.from(wrapper.querySelectorAll<HTMLInputElement>("input"));
  const ticked = () => inputs().filter((el) => el.checked).map((el) => el.value).join("");

  it("shows the server's change of a plain checkbox the user has not touched", () => {
    client.updateDOM(wrapper, plain("checkbox", ["a"], 1));
    client.updateDOM(wrapper, plain("checkbox", ["b"], 2));
    expect(ticked()).toBe("b");

    // The user's own pick stays, beside a box that the server changes.
    inputs()[0].checked = true;
    client.updateDOM(wrapper, plain("checkbox", ["b", "c"], 3));
    expect(ticked()).toBe("abc");
    inputs()[1].checked = false;
    client.updateDOM(wrapper, plain("checkbox", ["b"], 4));
    expect(ticked()).toBe("a");

    // Once the server has the user's pick, its later changes show again.
    client.updateDOM(wrapper, plain("checkbox", ["a"], 5));
    client.updateDOM(wrapper, plain("checkbox", [], 6));
    expect(ticked()).toBe("");
  });

  it.each([
    ["a", "b"],
    ["b", "a"],
    ["a", "c"],
    ["c", "a"],
  ])("shows the server's change of a plain radio group from %s to %s", (from, to) => {
    client.updateDOM(wrapper, plain("radio", [from], 1));
    client.updateDOM(wrapper, plain("radio", [to], 2));
    expect(ticked()).toBe(to);
    client.updateDOM(wrapper, plain("radio", [], 3));
    expect(ticked()).toBe("");
  });

  it.each([
    ["a", "b", "c"],
    ["a", "c", "b"],
    ["b", "a", "c"],
    ["b", "c", "a"],
    ["c", "a", "b"],
    ["c", "b", "a"],
  ])("keeps the user's radio when the server goes from %s to %s and the user picked %s", (from, to, picked) => {
    client.updateDOM(wrapper, plain("radio", [from], 1));
    inputs().find((el) => el.value === picked)!.checked = true;
    client.updateDOM(wrapper, plain("radio", [to], 2));
    expect(ticked()).toBe(picked);
    client.updateDOM(wrapper, plain("radio", [from], 3));
    expect(ticked()).toBe(picked);
  });

  it("preserves checkbox indeterminate state across morphdom updates", () => {
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="checkbox" class="select-all" value="all">`,
    };
    client.updateDOM(wrapper, initialTree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    cb.indeterminate = true;

    client.updateDOM(wrapper, initialTree);

    const cbAfter = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cbAfter.indeterminate).toBe(true);
  });

  it("data-lvt-force-update overrides checkbox preservation", () => {
    // Parent content differs between renders (v1 → v2) so morphdom
    // reaches the checkbox via normal diffing, not via the isEqualNode
    // subtree bypass (which the next test covers separately).
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="w"><span>v1</span><input type="checkbox" data-lvt-force-update value="f"></div>`,
    };
    client.updateDOM(wrapper, initialTree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    cb.checked = true;

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="w"><span>v2</span><input type="checkbox" data-lvt-force-update value="f"></div>`,
    };
    client.updateDOM(wrapper, updateTree);

    const cbAfter = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cbAfter.checked).toBe(false);
  });

  it("data-lvt-force-update overrides radio preservation", () => {
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="r"><span>v1</span>` +
         `<input type="radio" name="fg" data-lvt-force-update value="a">` +
         `<input type="radio" name="fg" value="b"></div>`,
    };
    client.updateDOM(wrapper, initialTree);

    const radios = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    radios[1].checked = true;

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="r"><span>v2</span>` +
         `<input type="radio" name="fg" data-lvt-force-update value="a" checked>` +
         `<input type="radio" name="fg" value="b"></div>`,
    };
    client.updateDOM(wrapper, updateTree);

    const afterUpdate = wrapper.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(afterUpdate[0].checked).toBe(true);
    expect(afterUpdate[1].checked).toBe(false);
  });

  it("data-lvt-force-update is one-shot and self-clears after the render", () => {
    const forceTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="lc"><span>v1</span><input type="checkbox" data-lvt-force-update value="lc"></div>`,
    };
    client.updateDOM(wrapper, forceTree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    cb.checked = true;

    // Server sends force-update to reset the checkbox.
    const resetTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="lc"><span>v2</span><input type="checkbox" data-lvt-force-update value="lc"></div>`,
    };
    client.updateDOM(wrapper, resetTree);

    const afterReset = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(afterReset.checked).toBe(false);
    // Attribute should be auto-stripped after processing.
    expect(afterReset.hasAttribute("data-lvt-force-update")).toBe(false);

    // User checks again.
    afterReset.checked = true;

    // Server sends a normal update (no data-lvt-force-update) — user
    // state should now be preserved since the attribute self-cleared.
    const normalTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="lc"><span>v3</span><input type="checkbox" value="lc"></div>`,
    };
    client.updateDOM(wrapper, normalTree);

    const afterNormal = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(afterNormal.checked).toBe(true);
  });

  it("data-lvt-force-update on newly added node is stripped after first render", () => {
    // When a node with data-lvt-force-update is first inserted via
    // onNodeAdded, the attribute is stripped from the live DOM. If the
    // server keeps sending it, each render still force-resets the state.
    const tree = {
      s: [`<form>`, `</form>`],
      0: `<div class="stable"><input type="checkbox" data-lvt-force-update value="x"></div>`,
    };
    client.updateDOM(wrapper, tree);

    const cb = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    // Attribute should be stripped after the initial render.
    expect(cb.hasAttribute("data-lvt-force-update")).toBe(false);

    cb.checked = true;

    // Server sends same tree again — since the attr was stripped from
    // fromEl, morphdom sees a diff and processes normally. The checkbox
    // block sees data-lvt-force-update on toEl and force-resets.
    client.updateDOM(wrapper, tree);

    const cbAfter = wrapper.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cbAfter.checked).toBe(false);
  });

  it("data-lvt-force-update resets checked state even when checkbox is focused", () => {
    // The checkbox preservation block runs BEFORE the focus guard, so
    // force-update resets the checked property even on a focused element.
    // The focus guard then skips the rest of the update (attributes, etc).
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="fc"><span>v1</span><input type="checkbox" data-lvt-force-update class="fc" value="fc"></div>`,
    };
    client.updateDOM(wrapper, initialTree);

    const cb = wrapper.querySelector<HTMLInputElement>('input.fc')!;
    cb.checked = true;
    cb.focus();

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<div data-key="fc"><span>v2</span><input type="checkbox" data-lvt-force-update class="fc" value="fc"></div>`,
    };
    client.updateDOM(wrapper, updateTree);

    const cbAfter = wrapper.querySelector<HTMLInputElement>('input.fc')!;
    expect(cbAfter.checked).toBe(false);
    // Attribute must be stripped even though onElUpdated didn't fire
    // (focus guard returned false). Eager strip in onBeforeElUpdated
    // prevents the attribute from getting stuck on focused elements.
    expect(cbAfter.hasAttribute("data-lvt-force-update")).toBe(false);
  });

  it("preserves datalist when its connected input is focused", () => {
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="opts" data-key="inp">` +
         `<datalist id="opts"><option value="alpha"><option value="bravo"></datalist>`,
    };
    client.updateDOM(wrapper, initialTree);

    const input = wrapper.querySelector('input[list="opts"]') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="opts" data-key="inp">` +
         `<datalist id="opts"><option value="alpha"><option value="bravo"><option value="charlie"></datalist>`,
    };
    client.updateDOM(wrapper, updateTree);

    const datalist = wrapper.querySelector('#opts') as HTMLDataListElement;
    expect(datalist.querySelectorAll('option').length).toBe(2);

    input.blur();
    client.updateDOM(wrapper, updateTree);

    const datalistAfter = wrapper.querySelector('#opts') as HTMLDataListElement;
    expect(datalistAfter.querySelectorAll('option').length).toBe(3);
  });

  it("data-lvt-force-update overrides datalist preservation while focused", () => {
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="force-opts" data-key="fi">` +
         `<datalist id="force-opts"><option value="a"><option value="b"></datalist>`,
    };
    client.updateDOM(wrapper, initialTree);

    const input = wrapper.querySelector('input[list="force-opts"]') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="force-opts" data-key="fi">` +
         `<datalist id="force-opts" data-lvt-force-update><option value="a"><option value="b"><option value="c"></datalist>`,
    };
    client.updateDOM(wrapper, updateTree);

    const datalist = wrapper.querySelector('#force-opts') as HTMLDataListElement;
    expect(datalist.querySelectorAll('option').length).toBe(3);
    expect(datalist.hasAttribute('data-lvt-force-update')).toBe(false);
  });

  it("updates datalist when its connected input is not focused", () => {
    const initialTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="opts2" data-key="inp2">` +
         `<datalist id="opts2"><option value="one"><option value="two"></datalist>`,
    };
    client.updateDOM(wrapper, initialTree);

    const updateTree = {
      s: [`<form>`, `</form>`],
      0: `<input type="text" list="opts2" data-key="inp2">` +
         `<datalist id="opts2"><option value="one"><option value="two"><option value="three"></datalist>`,
    };
    client.updateDOM(wrapper, updateTree);

    const datalist = wrapper.querySelector('#opts2') as HTMLDataListElement;
    expect(datalist.querySelectorAll('option').length).toBe(3);
  });

  it("defers entire morphdom pass when datalist input is focused", () => {
    const initialTree = {
      s: [`<div>`, `</div>`],
      0: `<span data-key="ts">12:00:00</span>` +
         `<dialog id="dlg" data-key="dlg">` +
           `<form data-key="frm">` +
             `<input type="text" list="dl-opts" data-key="dl-inp">` +
             `<datalist id="dl-opts"><option value="foo"><option value="bar"></datalist>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, initialTree);

    const input = wrapper.querySelector('input[list="dl-opts"]') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const updateTree = {
      s: [`<div>`, `</div>`],
      0: `<span data-key="ts">12:00:02</span>` +
         `<dialog id="dlg" data-key="dlg">` +
           `<form data-key="frm">` +
             `<input type="text" list="dl-opts" data-key="dl-inp">` +
             `<datalist id="dl-opts"><option value="foo"><option value="bar"><option value="baz"></datalist>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, updateTree);

    // Full-pass deferral: NOTHING updates while datalist input is focused —
    // any DOM mutation (even to siblings) dismisses the native dropdown.
    const datalist = wrapper.querySelector('#dl-opts') as HTMLDataListElement;
    expect(datalist.querySelectorAll('option').length).toBe(2);

    const ts = wrapper.querySelector('[data-key="ts"]') as HTMLElement;
    expect(ts.textContent).toBe("12:00:00");

    // After blur, the next update applies all pending changes.
    input.blur();
    client.updateDOM(wrapper, updateTree);

    const datalistAfter = wrapper.querySelector('#dl-opts') as HTMLDataListElement;
    expect(datalistAfter.querySelectorAll('option').length).toBe(3);

    const tsAfter = wrapper.querySelector('[data-key="ts"]') as HTMLElement;
    expect(tsAfter.textContent).toBe("12:00:02");
  });

  it("updates children of open dialog while preserving open state", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="my-dialog" data-key="my-dialog"><p>content</p></dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#my-dialog') as HTMLDialogElement;
    dialog.setAttribute('open', '');

    const updateTree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="my-dialog" data-key="my-dialog"><p>changed</p></dialog>`,
    };
    client.updateDOM(wrapper, updateTree);

    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector('p')!.textContent).toBe("changed");
  });

  it("server closes dialog via data-lvt-force-update", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="srv-close" data-key="srv-close"><p>content</p></dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#srv-close') as HTMLDialogElement;
    dialog.setAttribute('open', '');

    const closeTree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="srv-close" data-lvt-force-update data-key="srv-close"><p>updated</p></dialog>`,
    };
    client.updateDOM(wrapper, closeTree);

    const dialogAfter = wrapper.querySelector('#srv-close') as HTMLDialogElement;
    expect(dialogAfter.hasAttribute('open')).toBe(false);
    expect(dialogAfter.querySelector('p')!.textContent).toBe("updated");
    expect(dialogAfter.hasAttribute('data-lvt-force-update')).toBe(false);
  });

  it("updates dialog children while preserving open state", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<span data-key="ts">12:00:00</span>` +
         `<dialog id="full-dlg" data-key="full-dlg">` +
           `<form data-key="frm">` +
             `<label data-key="lbl">Folder</label>` +
             `<input type="text" list="dl-opts" data-key="dl-inp">` +
             `<datalist id="dl-opts"><option value="alpha"><option value="bravo"></datalist>` +
             `<button data-key="btn">Submit</button>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#full-dlg') as HTMLDialogElement;
    dialog.setAttribute('open', '');

    const updateTree = {
      s: [`<div>`, `</div>`],
      0: `<span data-key="ts">12:00:02</span>` +
         `<dialog id="full-dlg" data-key="full-dlg">` +
           `<form data-key="frm">` +
             `<label data-key="lbl">Directory</label>` +
             `<input type="text" list="dl-opts" data-key="dl-inp">` +
             `<datalist id="dl-opts"><option value="alpha"><option value="bravo"><option value="charlie"></datalist>` +
             `<button data-key="btn">Save</button>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, updateTree);

    // Siblings outside the dialog update normally.
    expect(wrapper.querySelector('[data-key="ts"]')!.textContent).toBe("12:00:02");
    // Dialog stays open.
    expect(dialog.hasAttribute('open')).toBe(true);
    // Dialog children update while open.
    expect(wrapper.querySelector('[data-key="lbl"]')!.textContent).toBe("Directory");
    expect(wrapper.querySelector('[data-key="btn"]')!.textContent).toBe("Save");
    expect(wrapper.querySelectorAll('#dl-opts option').length).toBe(3);
  });

  it("does not add open to dialog that was never opened", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="closed-dialog" data-key="closed-dialog"><p>content</p></dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#closed-dialog') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(false);

    client.updateDOM(wrapper, tree);

    const dialogAfter = wrapper.querySelector('#closed-dialog') as HTMLDialogElement;
    expect(dialogAfter.hasAttribute('open')).toBe(false);
  });

  it("data-lvt-force-update overrides dialog open preservation", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="force-dlg" open data-key="force-dlg"><p>content</p></dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#force-dlg') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(true);

    const updateTree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="force-dlg" open data-lvt-force-update data-key="force-dlg"><p>updated</p></dialog>`,
    };
    client.updateDOM(wrapper, updateTree);

    const dialogAfter = wrapper.querySelector('#force-dlg') as HTMLDialogElement;
    expect(dialogAfter.hasAttribute('open')).toBe(true);
    expect(dialogAfter.querySelector('p')!.textContent).toBe("updated");
    expect(dialogAfter.hasAttribute('data-lvt-force-update')).toBe(false);
  });

  it("applies server-sent validation errors inside open dialog", () => {
    const tree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="val-dlg" data-key="val-dlg">` +
           `<form data-key="val-frm">` +
             `<input name="title" data-key="val-inp">` +
             `<button data-key="val-btn">Add</button>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, tree);

    const dialog = wrapper.querySelector('#val-dlg') as HTMLDialogElement;
    dialog.setAttribute('open', '');
    expect(wrapper.querySelectorAll('small').length).toBe(0);

    const updateTree = {
      s: [`<div>`, `</div>`],
      0: `<dialog id="val-dlg" data-key="val-dlg">` +
           `<form data-key="val-frm">` +
             `<input name="title" aria-invalid="true" data-key="val-inp">` +
             `<small>Title is required</small>` +
             `<button data-key="val-btn">Add</button>` +
           `</form>` +
         `</dialog>`,
    };
    client.updateDOM(wrapper, updateTree);

    expect(dialog.hasAttribute('open')).toBe(true);
    const smalls = wrapper.querySelectorAll('small');
    expect(smalls.length).toBe(1);
    expect(smalls[0].textContent).toBe("Title is required");
    const input = wrapper.querySelector('input[name="title"]') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe("true");
  });

  it("details lvt-ignore-attrs: user-collapsed default-OPEN folder stays collapsed", () => {
    // A server-default-expanded folder (<details open>) that the user collapses
    // must STAY collapsed across re-renders. Plain lvt-ignore-attrs can't do this
    // (it only revives server-omitted attrs); the dedicated <details> open-sync
    // makes the live state win in this direction too.
    const initialTree = {
      s: [
        `<details lvt-ignore-attrs open data-key="d"><summary>changed</summary>`,
        `</details>`,
      ],
      0: `<a class="file" data-key="f">b.go</a>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);

    // User collapses the auto-expanded folder.
    details.removeAttribute("open");
    expect(details.open).toBe(false);

    // Server re-renders, still emitting `open` (it's a default-open folder), and
    // updates a child (file selection).
    client.updateDOM(wrapper, {
      s: [
        `<details lvt-ignore-attrs open data-key="d"><summary>changed</summary>`,
        `</details>`,
      ],
      0: `<a class="file selected" data-key="f">b.go</a>`,
    });

    const after = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(after.open).toBe(false); // stays collapsed — the fix
    // Child still updated.
    expect(wrapper.querySelector("a.file")!.className).toBe("file selected");
  });

  it("details lvt-ignore-attrs: user-opened default-CLOSED folder stays open + children update", () => {
    const initialTree = {
      s: [
        `<details lvt-ignore-attrs data-key="d2"><summary>src</summary>`,
        `</details>`,
      ],
      0: `<a class="file" data-key="f2">a.go</a>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);

    details.setAttribute("open", ""); // user expands
    expect(details.open).toBe(true);

    // Server re-render (still omits open) with a child change.
    client.updateDOM(wrapper, { 0: `<a class="file selected" data-key="f2">a.go</a>` });

    const after = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(after.open).toBe(true); // stays open
    expect(wrapper.querySelector("a.file")!.className).toBe("file selected");
  });

  it("details lvt-ignore-attrs: data-lvt-force-update lets the server reassert open state", () => {
    const initialTree = {
      s: [
        `<details lvt-ignore-attrs open data-key="d3"><summary>x</summary>`,
        `</details>`,
      ],
      0: `<span>v1</span>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    details.removeAttribute("open"); // user collapses
    expect(details.open).toBe(false);

    // Server force-updates to reassert open.
    client.updateDOM(wrapper, {
      s: [
        `<details lvt-ignore-attrs open data-lvt-force-update data-key="d3"><summary>x</summary>`,
        `</details>`,
      ],
      0: `<span>v2</span>`,
    });

    const after = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(after.open).toBe(true); // server wins under force-update
    expect(after.hasAttribute("data-lvt-force-update")).toBe(false); // self-clears
  });

  it("bare <details> (no lvt-ignore-attrs) keeps default server-wins behaviour", () => {
    // Control: without the opt-in, the user's open state is clobbered by the
    // server's HTML, matching the documented default.
    const initialTree = {
      s: [`<details data-key="d4"><summary>src</summary>`, `</details>`],
      0: `<a class="file" data-key="f4">c.go</a>`,
    };
    client.updateDOM(wrapper, initialTree);

    const details = wrapper.querySelector("details") as HTMLDetailsElement;
    details.setAttribute("open", "");
    expect(details.open).toBe(true);

    client.updateDOM(wrapper, { 0: `<a class="file x" data-key="f4">c.go</a>` });

    const after = wrapper.querySelector("details") as HTMLDetailsElement;
    expect(after.open).toBe(false); // clobbered — server wins
  });

  it("preserves the element's children as well", () => {
    // lvt-ignore is a full-element bail-out: attributes, children,
    // everything stays as-is. Useful for third-party widgets that
    // mutate their own DOM.
    const initialTree = {
      s: [`<div lvt-ignore class="widget">`, `</div>`],
      0: "initial content",
    };
    client.updateDOM(wrapper, initialTree);

    const widget = wrapper.querySelector(".widget") as HTMLElement;
    expect(widget.textContent).toBe("initial content");

    // Simulate a third-party widget mutating its own children via
    // safe DOM methods (the livetemplate contract applies regardless
    // of how the client-side mutation happened).
    widget.replaceChildren();
    const span = document.createElement("span");
    span.textContent = "widget-modified";
    widget.appendChild(span);

    // Server sends an update that would otherwise replace the content.
    const updateTree = { 0: "server-updated content" };
    client.updateDOM(wrapper, updateTree);

    const widgetAfter = wrapper.querySelector(".widget") as HTMLElement;
    // The widget's own mutation survives — morphdom never touched it.
    expect(widgetAfter.textContent).toBe("widget-modified");
    expect(widgetAfter.querySelector("span")).not.toBeNull();
  });
});
