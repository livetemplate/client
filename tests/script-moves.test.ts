/**
 * A page script moves rows and sends an action, as a drag does. If the server refuses
 * the action, the rows go back. A sort that has nothing to do with the action stays.
 */
import { ScriptMoves } from "../dom/script-moves";
import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const ROW = ['<li data-key="', '">', "</li>"];
const rows = (...keys: string[]) => (keys.length ? { s: ROW, d: keys.map((k) => ({ 0: k, 1: k })) } : "");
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
    answer(ok);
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

  it("goes back with a later action if the drag sent none", async () => {
    await drag("2", "b");
    press(wrapper.querySelector("button")!);
    move("save");
    answer(refused("save"));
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

  it("goes back with a later action if the script moved the row at the release", async () => {
    press(row("2"));
    on(row("2"), "pointermove", { clientX: 40, clientY: 0, buttons: 1 });
    on(row("2"), "pointerup");
    list("b").append(row("2"));
    await tick();
    press(wrapper.querySelector("button")!);
    move("save");
    answer(refused("save"));
    expect(both()).toBe("1,2,3|");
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

  it("goes back after several arrow keys on one element", async () => {
    for (let i = 0; i < 2; i++) {
      key(list("a"), "ArrowDown");
      list("a").append(list("a").firstElementChild!);
      await tick();
    }
    key(list("a"), "Enter");
    move();
    answer(refused("move"));
    expect(keys("a")).toBe("1,2,3");
  });

  describe("with many rows", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `${i}`);
    /** Moves the first row to the end, n times, in one act. */
    const moveOften = async (n: number) => {
      press(list("a"));
      for (let i = 0; i < n; i++) list("a").append(list("a").firstElementChild!);
      await tick();
      move();
    };

    it("leaves all rows where they are if a script moved too many of them", async () => {
      receive({ tree: { 0: rows(...many(3)) } });
      await moveOften(10_003);
      const now = keys("a");
      expect(now).not.toBe("0,1,2");
      answer(refused("move"));
      expect(keys("a")).toBe(now);
    });

    it("notes a sort of a long table in a time that grows with its rows", () => {
      // Without a page, because jsdom needs 40 s to move so many rows. A search for each
      // row in all moves stopped Chrome for half a second.
      const time = (n: number) => {
        const table = document.createElement("div");
        const els = many(n).map(() => table.appendChild(document.createElement("p")));
        const record = (addedNodes: Element[], removedNodes: Element[]) =>
          ({ type: "childList", target: table, addedNodes, removedNodes, previousSibling: null, nextSibling: null }) as unknown as MutationRecord;
        const records = [...els.map((el) => record([], [el])), ...els.map((el) => record([el], []))];
        const start = performance.now();
        new ScriptMoves(() => {}).note(records, table);
        return performance.now() - start;
      };
      time(1000);
      expect(time(9000)).toBeLessThan(40 * Math.max(time(900), 1));
    });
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

  it("takes back only the refused one of two drags", async () => {
    await drag("1", "b");
    move();
    await drag("2", "b");
    move();
    answer(refused("move"), {}, 1);
    expect(both()).toBe("1,3|2");
    answer(ok, {}, 0);
    expect(both()).toBe("1,3|2");
  });

  it("takes back the second of two drags and keeps the first", async () => {
    await drag("1", "b");
    move();
    await drag("2", "b");
    move();
    answer(ok, {}, 1);
    answer(refused("move"), {}, 0);
    expect(both()).toBe("2,3|1");
  });

  it.each([
    ["the second one is accepted", ok, "2,3|1"],
    ["both are refused", refused("move"), "1,2,3|"],
  ])("with a second drag of the same row, %s", async (_, second, want) => {
    await drag("1", "b");
    move();
    await drag("1", "a");
    await drag("1", "b");
    move();
    answer(refused("move"), {}, 1);
    expect(both()).toBe("2,3|1");
    answer(second, {}, 0);
    expect(both()).toBe(want);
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

    it("stays after a server error, because nobody knows what it did", async () => {
      reply(500, {});
      await drag("2", "b");
      move();
      await tick();
      expect(both()).toBe("1,3|2");
    });
  });
});
