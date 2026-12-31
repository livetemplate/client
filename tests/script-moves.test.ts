/**
 * A row is dragged if a script moves an element that holds the place of the last press.
 * An action that goes out before the next press takes the lists of the row. If the server
 * refuses it, they get the order of the server. A sort of other elements stays.
 */
import { ScriptMoves } from "../dom/script-moves";
import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const ROW = ['<li data-key="', '">', "</li>"];
/** As the server sends a list: it says where the key of a row is. */
const rows = (...keys: string[]) => (keys.length ? { s: ROW, d: keys.map((k) => ({ 0: k, 1: k })), m: { idKey: "0" } } : "");
const page = (left: string[], right: string[], error = "") => ({
  s: ['<ul id="a">', '</ul><ul id="b">', '</ul><form name="save"><input name="note"><button>Save</button></form><p>', "</p>"],
  0: rows(...left),
  1: rows(...right),
  2: error,
});
const ok = { success: true, errors: {} };
const refused = (action: string) => ({ success: false, errors: { _general: "no" }, action });

describe("rows that a script moved go back if the server refuses the action", () => {
  let client: any;
  let wrapper: HTMLElement;

  const tick = () => new Promise((done) => setTimeout(done, 2));
  const list = (id: string) => wrapper.querySelector<HTMLElement>(`#${id}`)!;
  const row = (key: string) => wrapper.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
  const keys = (id: string) => Array.from(list(id).children, (el) => el.textContent).join();
  const both = () => `${keys("a")}|${keys("b")}`;
  const socket = () => mockSockets[mockSockets.length - 1];
  const receive = (message: object) => client.receive(JSON.stringify(message));
  const sent = () => socket().sent.map((text) => JSON.parse(text)).filter((m) => m.action);
  /** The number of the message that was sent `back` messages ago. */
  const number = (back = 0) => sent()[sent().length - 1 - back].n;
  const answer = (meta: any, tree: object = {}, back = 0) => receive({ tree, meta: { action: "move", ...meta }, n: number(back) });
  const on = (el: Element, type: string, init: object = {}) =>
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  const press = (el: Element) => on(el, "pointerdown", { clientX: 0, clientY: 0 });
  const key = (el: Element, name: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  /** The user drags a row, and the script of the page moves it. */
  const drag = async (which: string, to: string, before: string | null = null) => {
    press(row(which));
    on(row(which), "pointermove", { clientX: 40, clientY: 0, buttons: 1 });
    list(to).insertBefore(row(which), before ? row(before) : null);
    await tick();
    on(row(which), "pointerup");
  };
  const move = (name = "move") => client.send({ action: name, data: {} });

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "script-moves");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const connecting = client.connect();
    await tick();
    socket().simulateOpen();
    await connecting;
    receive({ tree: page(["1", "2", "3"], []), meta: ok });
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  it("goes back from another list that was empty", async () => {
    const two = row("2");
    await drag("2", "b");
    move();
    expect(both()).toBe("1,3|2");
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
    expect(row("2")).toBe(two);
  });

  it("goes back in the same list, also with an error text", async () => {
    await drag("3", "a", "1");
    move();
    answer(refused("move"), { 2: "not allowed" });
    expect(both()).toBe("1,2,3|");
    expect(wrapper.querySelector("p")!.textContent).toBe("not allowed");
  });

  it("stays if the server accepts", async () => {
    await drag("2", "b");
    move();
    answer(ok, { 0: rows("1", "3"), 1: rows("2") });
    expect(both()).toBe("1,3|2");
    await drag("1", "b");
    move();
    answer(refused("move"));
    expect(both()).toBe("1,3|2");
  });

  it("goes back if the script sends before it moves, in the same task", async () => {
    press(row("2"));
    move();
    list("b").append(row("2"));
    on(row("2"), "pointerup");
    await tick();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("goes back if the action goes out later", async () => {
    await drag("2", "b");
    await tick();
    move();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("stays if the drag sent no action, also when a later action is refused", async () => {
    await drag("3", "a", "1");
    press(wrapper.querySelector("button")!);
    move("save");
    answer(refused("save"), { 2: "not saved" });
    expect(both()).toBe("3,1,2|");
  });

  it("is not ended by keys while the pointer is down", async () => {
    press(row("2"));
    key(wrapper.querySelector("input")!, "Escape");
    list("b").append(row("2"));
    on(row("2"), "pointerup");
    move();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("goes back with native drag events", async () => {
    press(row("2"));
    on(row("2"), "dragstart");
    on(row("2"), "pointercancel");
    list("b").append(row("2"));
    await tick();
    move("drop");
    on(row("2"), "dragend");
    answer(refused("drop"));
    expect(both()).toBe("1,2,3|");
  });

  it.each([
    ["a click", (el: Element) => press(el)],
    ["a key", (el: Element) => key(el, "Enter")],
  ])("keeps a sort by %s when another action is refused", async (_, act) => {
    act(list("a"));
    list("a").append(row("2"), row("1"));
    await tick();
    act(wrapper.querySelector("button")!);
    move("save");
    answer(refused("save"), { 2: "not saved" });
    expect(keys("a")).toBe("3,2,1");
  });

  it("keeps a sort if the pointer shook at the click that made it", async () => {
    press(list("a"));
    on(list("a"), "pointermove", { clientX: 8, clientY: 0, buttons: 1 });
    on(list("a"), "pointerup");
    on(list("a"), "click");
    list("a").append(row("1"));
    await tick();
    press(wrapper.querySelector("button")!);
    move("save");
    answer(refused("save"), { 2: "not saved" });
    expect(keys("a")).toBe("2,3,1");
  });

  it("goes back if the script moved the row at the release", async () => {
    press(row("2"));
    on(row("2"), "pointerup");
    list("b").append(row("2"));
    move();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("keeps a sort during a press on a different row", async () => {
    press(row("3"));
    list("a").append(row("1"));
    await tick();
    move("save");
    answer(refused("save"), { 2: "not saved" });
    expect(keys("a")).toBe("2,3,1");
  });

  it("keeps a sort when a save during the typing is refused", async () => {
    press(list("a"));
    list("a").append(row("1"));
    await tick();
    const n = client.actions.next();
    client.passOn({ action: "change", data: {} }, { automatic: true });
    answer(refused("change"), {}, 0);
    expect(sent().pop().n).toBeGreaterThan(n);
    expect(keys("a")).toBe("2,3,1");
  });

  it("goes back after several arrow keys on one row", async () => {
    const one = row("1");
    for (let i = 0; i < 2; i++) {
      key(one, "ArrowDown");
      list("a").insertBefore(one, one.nextElementSibling!.nextElementSibling);
      await tick();
    }
    expect(keys("a")).toBe("2,3,1");
    key(one, "Enter");
    move();
    answer(refused("move"));
    expect(keys("a")).toBe("1,2,3");
  });

  it("keeps a sort that a script made after the action of a click went out", async () => {
    press(wrapper.querySelector("button")!);
    move("save");
    list("a").append(row("2"), row("1"));
    await tick();
    answer(refused("save"), { 2: "not saved" });
    expect(keys("a")).toBe("3,2,1");
  });

  it("keeps a sort that comes after a swipe", async () => {
    press(row("1"));
    on(row("1"), "pointercancel");
    press(wrapper.querySelector("button")!);
    list("a").append(row("2"), row("1"));
    move("save");
    answer(refused("save"), { 2: "not saved" });
    expect(keys("a")).toBe("3,2,1");
  });

  it("notes a sort of a long table in a time that grows with its rows", () => {
    // The records are made by hand, because jsdom needs 40 s to move so many rows. A search
    // for each row in all moves stopped Chrome for half a second.
    const time = (n: number) => {
      const table = document.body.appendChild(document.createElement("div"));
      const els = Array.from({ length: n }, () => table.appendChild(document.createElement("p")));
      const record = (addedNodes: Element[], removedNodes: Element[]) =>
        ({ type: "childList", target: table, addedNodes, removedNodes }) as unknown as MutationRecord;
      const records = [...els.map((el) => record([], [el])), ...els.map((el) => record([el], []))];
      const moves = new ScriptMoves(() => {}, () => {});
      moves.listen();
      press(els[0]);
      const start = performance.now();
      moves.note(records);
      const took = performance.now() - start;
      moves.reset();
      table.remove();
      return took;
    };
    time(1000);
    expect(time(9000)).toBeLessThan(40 * Math.max(time(900), 1));
  });

  it.each<[string, () => Promise<void> | void]>([
    ["over a list that the press is not in", () => {
      list("b").append(row("2"));
      list("a").append(row("2"));
      list("b").append(row("2"));
    }],
    ["in a later task than it took it out", async () => {
      const two = row("2");
      two.remove();
      await tick();
      list("b").append(two);
    }],
    ["after it moved the list of the row", () => {
      wrapper.querySelector("form")!.before(list("a"));
      list("b").append(row("2"));
    }],
  ])("goes back if the script moved the row %s", async (_, script) => {
    press(row("2"));
    await script();
    await tick();
    on(row("2"), "pointerup");
    move();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("reads no list of nodes for a sort beside the press", () => {
    // Chrome makes such a list when a script reads it. A sort of 9,000 rows then took 100 ms more.
    let reads = 0;
    const at = wrapper.appendChild(document.createElement("button"));
    const table = wrapper.appendChild(document.createElement("div"));
    const record = {
      type: "childList",
      target: table,
      get addedNodes() {
        reads++;
        return [];
      },
      get removedNodes() {
        reads++;
        return [];
      },
    } as unknown as MutationRecord;
    const moves = new ScriptMoves(() => {}, () => {});
    moves.listen();
    press(at);
    moves.note([record, record]);
    moves.reset();
    expect(reads).toBe(0);
  });

  it("leaves the order of the server if the server changed the rows before the refusal", async () => {
    await drag("3", "a", "1");
    move();
    receive({ tree: { 0: rows("1", "2", "3", "4") } });
    answer(refused("move"));
    expect(keys("a")).toBe("1,2,3,4");
  });

  it.each([
    ["the list that it left", { 0: rows("1", "2", "3", "4") }, "1,2,3,4|"],
    ["the list that it went to", { 1: rows("x") }, "1,2,3|x"],
  ])("is where the server says after a push to %s, and a refusal", async (_, tree, want) => {
    await drag("2", "b");
    move();
    receive({ tree });
    answer(refused("move"));
    expect(both()).toBe(want);
  });

  it("goes back after a push that changes no rows", async () => {
    await drag("2", "b");
    move();
    receive({ tree: { 2: "news" } });
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  /** What the server sends after it moved these rows. */
  const moved = (left: string[], right: string[]) => ({ 0: rows(...left), 1: rows(...right) });

  it.each([
    ["the first of two drags is refused", refused("move"), {}, ok, moved(["1", "3"], ["2"]), "1,3|2"],
    ["the second of two drags is refused", ok, moved(["2", "3"], ["1"]), refused("move"), {}, "2,3|1"],
    ["both drags are refused", refused("move"), {}, refused("move"), {}, "1,2,3|"],
  ])("waits for the last answer: %s", async (_, first, firstTree, second, secondTree, want) => {
    await drag("1", "b");
    move();
    await drag("2", "b");
    move();
    answer(first, firstTree, 1);
    expect(both()).toBe(first === ok ? "2,3|1" : "3|1,2");
    answer(second, secondTree, 0);
    expect(both()).toBe(want);
  });

  it("waits for the action of a drag that is not sent yet", async () => {
    await drag("1", "b");
    move();
    await drag("2", "b");
    answer(refused("move"));
    expect(both()).toBe("3|1,2");
    move();
    answer(refused("move"));
    expect(both()).toBe("1,2,3|");
  });

  it("gets the order of the server at the next press if the drag sent no action", async () => {
    await drag("1", "b");
    move();
    await drag("2", "b");
    answer(refused("move"));
    press(wrapper.querySelector("button")!);
    expect(both()).toBe("1,2,3|");
  });

  describe("while the pointer is down on a dragged row", () => {
    /** As `drag`, but the user still holds the row. */
    const hold = async (which: string, to: string, before: string | null = null) => {
      press(row(which));
      list(to).insertBefore(row(which), before ? row(before) : null);
      await tick();
    };
    const release = (which: string) => on(row(which), "pointerup");
    const push = (tree: object) => receive({ tree });

    beforeEach(() => push({ 1: rows("6", "7") }));

    it("is not held after a press of the right button, whose release a menu can take", async () => {
      on(row("2"), "pointerdown", { button: 2 });
      list("b").append(row("2"));
      await tick();
      push({ 1: rows("6", "7", "8") });
      expect(both()).toBe("1,2,3|6,7,8");
    });

    it.each([
      ["held after the browser started a drag", false, "1,3|6,7,2,8"],
      ["not held if the page cancelled the drag of the browser", true, "1,2,3|6,7,8"],
    ])("is %s, when the pointer is cancelled", async (_, isCancelled, want) => {
      if (isCancelled) row("2").addEventListener("dragstart", (e) => e.preventDefault());
      press(row("2"));
      on(row("2"), "dragstart");
      list("b").append(row("2"));
      await tick();
      on(row("2"), "pointercancel");
      push({ 1: rows("6", "7", "8") });
      expect(both()).toBe(want);
    });

    it.each([
      ["its new list gets a row", { 1: rows("6", "7", "8") }, "1,3|6,2,7,8"],
      ["its new list loses a row", { 1: rows("7") }, "1,3|2,7"],
      ["its old list gets a row", { 0: rows("9", "1", "2", "3") }, "9,1,3|6,2,7"],
      ["only a text changes", { 2: "news" }, "1,3|6,2,7"],
    ])("stays when %s", async (_, tree, want) => {
      const two = row("2");
      await hold("2", "b", "7");
      push(tree);
      expect(both()).toBe(want);
      expect(row("2")).toBe(two);
      release("2");
      move();
      answer(refused("move"));
      expect(row("2")).toBe(two);
      expect(list("a").contains(two)).toBe(true);
      expect(wrapper.querySelectorAll('[data-key="2"]')).toHaveLength(1);
    });

    it("stays at its place in its own list, also when the server reorders the rows", async () => {
      await hold("3", "a", "1");
      push({ 0: rows("2", "1", "3") });
      expect(keys("a")).toBe("3,1,2");
      release("3");
      move();
      answer(refused("move"));
      expect(keys("a")).toBe("2,1,3");
    });

    it.each([
      ["another list", "b", "1,3,2|6,7,2"],
      ["its own list", "a", "1,3,2,2|6,7"],
    ])("leaves the copy that a drag library shows under the pointer, with the row in %s", async (_, to, want) => {
      const two = row("2");
      press(two);
      list("a").append(two.cloneNode(true));
      list(to).append(two);
      await tick();
      push({ 2: "news" });
      expect(both()).toBe(want);
      expect(two.parentElement).toBe(list(to));
    });

    it("is gone if the server removes it", async () => {
      await hold("2", "b");
      push({ 0: rows("1", "3") });
      expect(both()).toBe("1,3|6,7");
    });

    it("gets the order of the server at the next press, if no action went out", async () => {
      await hold("2", "b");
      push({ 2: "news" });
      release("2");
      expect(both()).toBe("1,3|6,7,2");
      press(wrapper.querySelector("button")!);
      expect(both()).toBe("1,2,3|6,7");
    });

    it("gets the order of the server with the answer, also if the server accepts", async () => {
      await hold("3", "a", "1");
      push({ 0: rows("2", "1", "3") });
      release("3");
      move();
      answer(ok);
      expect(keys("a")).toBe("2,1,3");
    });

    it("stays at the next press without an update before the release", async () => {
      await hold("2", "b");
      release("2");
      press(wrapper.querySelector("button")!);
      expect(both()).toBe("1,3|6,7,2");
    });

    it("ends with a native drag whose row another person removed", async () => {
      press(row("2"));
      const el = row("2");
      on(el, "dragstart");
      on(el, "pointercancel");
      list("a").append(el);
      await tick();
      receive({ tree: { 0: rows("1", "3") } });
      expect(el.isConnected).toBe(false);
      on(el, "dragend"); // the window does not hear of it
      receive({ tree: { 0: rows("3", "1") } });
      expect(keys("a")).toBe("3,1");
      receive({ tree: { 0: rows("1", "3") } });
      expect(keys("a")).toBe("1,3");
    });

    it("stays during a drag of the browser, which cancels the pointer", async () => {
      press(row("2"));
      on(row("2"), "dragstart");
      on(row("2"), "pointercancel");
      list("b").append(row("2"));
      await tick();
      push({ 2: "news" });
      expect(both()).toBe("1,3|6,7,2");
      on(row("2"), "dragend");
      push({ 2: "more" });
      expect(both()).toBe("1,2,3|6,7");
    });

    it("waits with the refusal of the drag before it", async () => {
      await drag("1", "b");
      move();
      await hold("2", "b");
      answer(refused("move"));
      expect(both()).toBe("3|6,7,1,2");
    });
  });

  describe("while the pointer is down on a row that no script moved", () => {
    const release = (el: Element, type = "pointerup") => on(el, type);
    const push = (tree: object) => receive({ tree });
    const sort = () => push({ 0: [["o", ["3", "2", "1"]]] });
    const afterClick = () => new Promise((done) => setTimeout(done, 60));

    it("a sort waits for the click", async () => {
      press(row("1"));
      sort();
      expect(keys("a")).toBe("1,2,3");
      release(row("1"));
      await tick();
      expect(keys("a")).toBe("1,2,3");
      await afterClick();
      expect(keys("a")).toBe("3,2,1");
    });

    it("texts, new rows and rows that go do not wait", async () => {
      const one = row("1");
      press(one);
      sort();
      push({ 0: rows("4", "3", "1"), 2: "news" });
      expect(row("1")).toBe(one);
      expect(keys("a").split(",").sort().join()).toBe("1,3,4");
      expect(keys("a").indexOf("1")).toBeLessThan(keys("a").indexOf("3"));
      expect(wrapper.textContent).toContain("news");
      release(one);
      await afterClick();
      expect(keys("a")).toBe("4,3,1");
    });

    it("a touch that becomes a scroll ends the wait", async () => {
      press(row("1"));
      sort();
      release(row("1"), "pointercancel");
      await afterClick();
      expect(keys("a")).toBe("3,2,1");
    });

    it("a release that the page does not hear ends the wait at the next move", async () => {
      press(row("1"));
      sort();
      on(row("2"), "pointermove", { buttons: 1 });
      await afterClick();
      expect(keys("a")).toBe("1,2,3");
      on(row("2"), "pointermove");
      await afterClick();
      expect(keys("a")).toBe("3,2,1");
    });

    it("a second press before the end of the first one waits too", async () => {
      press(row("1"));
      sort();
      release(row("1"));
      press(row("1"));
      await afterClick();
      expect(keys("a")).toBe("1,2,3");
      release(row("1"));
      await afterClick();
      expect(keys("a")).toBe("3,2,1");
    });

    it("a row that goes takes nothing with it", async () => {
      press(row("1"));
      sort();
      push({ 0: rows("3", "2") });
      release(document.body);
      await afterClick();
      expect(keys("a")).toBe("3,2");
    });

    it.each([
      ["on another list", () => list("b")],
      ["on a button", () => wrapper.querySelector("button")!],
    ])("a sort does not wait for a press %s", (_name, at) => {
      press(at());
      sort();
      expect(keys("a")).toBe("3,2,1");
    });

    it("a sort does not wait without a press, or after the right button", () => {
      on(row("1"), "pointerdown", { button: 2 });
      sort();
      expect(keys("a")).toBe("3,2,1");
    });

    it("the drag after it keeps its rule", async () => {
      press(row("1"));
      sort();
      list("b").append(row("1"));
      await tick();
      push({ 2: "news" });
      expect(both()).toBe("2,3|1");
      release(row("1"));
      await afterClick();
      expect(both()).toBe("2,3|1");
      press(wrapper.querySelector("button")!);
      expect(both()).toBe("3,2,1|");
    });
  });

  describe("over HTTP", () => {
    const reply = (status: number, body: object) =>
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: status < 400,
        status,
        redirected: false,
        url: "http://localhost/",
        headers: new Headers({ "Content-Type": "application/json" }),
        text: async () => JSON.stringify(body),
      });

    beforeEach(() => {
      client.useHTTP = true;
    });

    it.each([
      ["an answer with an error", 200, { tree: {}, meta: refused("move") }],
      ["429", 429, {}],
      ["404", 404, {}],
    ])("goes back after %s", async (_, status, body) => {
      reply(status, body);
      await drag("2", "b");
      move();
      await tick();
      expect(both()).toBe("1,2,3|");
    });

    // Core sends the full page if it does not know what the browser shows. The page must then look
    // as after an answer that has only the changes.
    describe.each([
      ["with the changes", (error: string) => (error ? { 2: error } : {})],
      ["with the full page", (error: string) => page(["1", "2", "3"], [], error)],
    ])("after an answer %s", (_, tree) => {
      it.each([
        ["no", ok, "", "1,3|2"],
        ["no", refused("move"), "", "1,2,3|"],
        ["a", refused("move"), "not allowed", "1,2,3|"],
      ])("that brings %s new text, a dragged row is where the answer says", async (_, meta, error, want) => {
        reply(200, { tree: tree(error), meta: { action: "move", ...meta } });
        await drag("2", "b");
        move();
        await tick();
        expect(both()).toBe(want);
        expect(wrapper.querySelector("p")!.textContent).toBe(error);
      });

      it.each([["accepted", ok], ["refused", refused("save")]])("what scripts changed stays if an action without a change is %s", async (_, meta) => {
        reply(200, { tree: tree(""), meta: { action: "save", ...meta } });
        list("a").append(row("2"), row("1"));
        const button = wrapper.querySelector("button")!;
        button.className = "busy";
        await tick();
        press(button);
        move("save");
        await tick();
        expect(keys("a")).toBe("3,2,1");
        expect(button.className).toBe("busy");
      });

      it("a form waits no longer", async () => {
        reply(200, { tree: tree(""), meta: { action: "save", ...ok } });
        const form = wrapper.querySelector("form")!;
        const ended = jest.fn();
        form.addEventListener("lvt:done", ended);
        form.requestSubmit(form.querySelector("button")!);
        await tick();
        expect(ended).toHaveBeenCalledTimes(1);
        expect(form.hasAttribute("aria-busy")).toBe(false);
      });
    });

    it("goes back if the full page comes without an action", async () => {
      await drag("2", "b");
      receive({ tree: page(["1", "2", "3"], []) });
      expect(both()).toBe("1,2,3|");
    });

    it("stays after a server error, because nobody knows what it did", async () => {
      reply(500, {});
      await drag("2", "b");
      move();
      await tick();
      expect(both()).toBe("1,3|2");
    });
  });
});

describe("a card in a list in a row, while the pointer is down on it", () => {
  const card = ['<li data-key="', '">', "</li>"];
  const cards = (...texts: string[]) => (texts.length ? { s: card, d: texts.map((t) => ({ 0: t.split(" ")[0], 1: t })) } : "");
  const column = (key: string, ...texts: string[]) => ({ 0: key, 1: cards(...texts) });
  const board = (...columns: object[]) => ({ s: ['<div id="board">', "</div>"], 0: { s: ['<ul data-key="', '">', "</ul>"], d: columns } });

  it("keeps its place over two updates, and each text goes to its own card", async () => {
    installMockWebSocket();
    installFetchStub();
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "cards-held");
    document.body.replaceChildren(wrapper);
    const client: any = new LiveTemplateClient({ logLevel: "silent" } as any);
    const connecting = client.connect();
    await new Promise((done) => setTimeout(done, 2));
    mockSockets[mockSockets.length - 1].simulateOpen();
    await connecting;
    const show = (tree: object) => client.receive(JSON.stringify({ tree, meta: { success: true, errors: {} } }));
    const texts = () => Array.from(wrapper.querySelectorAll("ul"), (ul) => `${ul.dataset.key}:${Array.from(ul.children, (li) => li.textContent).join()}`).join(" ");
    show(board(column("a", "1", "2", "3"), column("b", "6", "7")));

    const two = wrapper.querySelector<HTMLElement>('li[data-key="2"]')!;
    two.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    wrapper.querySelector('[data-key="b"]')!.prepend(two);
    await new Promise((done) => setTimeout(done, 2));

    show(board(column("a", "1", "2 new", "3 new"), column("b", "6", "7 new")));
    expect(texts()).toBe("a:1,3 new b:2 new,6,7 new");
    show(board(column("a", "0", "1 x", "2 x", "3 x"), column("b", "6 x", "7", "8")));
    expect(texts()).toBe("a:0,1 x,3 x b:2 x,6 x,7,8");
    expect(wrapper.querySelector('li[data-key="2"]')).toBe(two);

    two.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    two.parentElement!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(texts()).toBe("a:0,1 x,2 x,3 x b:6 x,7,8");
    client.disconnect();
  });
});
