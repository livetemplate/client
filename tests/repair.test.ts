/**
 * An update that the client cannot apply. The client asks for the full page one
 * time, and a form still gets the answer to its own action.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { FULL_PAGE } from "../state/repair";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const ROWS = ['<li data-key="', '">', "</li>"];
const STATICS = ["<form name='save'><input name='title'><button>Save</button></form><ul>", "</ul><p>", "</p>"];
const row = (key: string, text = key) => ({ 0: key, 1: text });
const full = (text: string, ...rows: object[]) => ({
  s: STATICS,
  0: { d: rows, s: ROWS, m: { idKey: "0" } },
  1: text,
});
const saved = { success: true, errors: {}, action: "save" };
/** An update that Merge cannot do: the browser has no such row. */
const BROKEN = { 0: [["u", "nope", { 1: "new" }]], 1: "after" };

describe.each(["WebSocket", "HTTP"])("an update that fails, over %s", (transport) => {
  const overSocket = transport === "WebSocket";
  let client: any;
  let wrapper: HTMLElement;
  let events: string[];
  let asked: number;
  /** Over HTTP: the answers to the next posts, and to a request for the full page. */
  let answerPost: ((message: object) => void) | undefined;
  let answerFull: (message: object | null) => void;

  const tick = () => new Promise((done) => setTimeout(done));
  const json = (message: object | null) =>
    message && { ok: true, headers: new Map(), text: async () => JSON.stringify(message) };

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "repair");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    events = [];
    asked = 0;
    const connecting = client.connect();
    await tick();
    mockSockets[0].simulateOpen();
    await connecting;
    push({ tree: full("one", row("a"), row("b")) });
    for (const type of ["lvt:done", "lvt:success", "lvt:error", "lvt:updated"]) {
      wrapper.addEventListener(type, (e: any) => events.push([type, e.detail?.code ?? e.detail?.action].join(" ").trim()), true);
    }
    if (overSocket) {
      mockSockets[0].send = jest.fn((text: string) => {
        if (JSON.parse(text).action === FULL_PAGE) asked++;
      }) as any;
      answerFull = (message) => push(message ?? { tree: {}, meta: { success: false, errors: { _general: "x" }, action: FULL_PAGE } });
    } else {
      client.useHTTP = true;
      (globalThis.fetch as jest.Mock).mockImplementation((_url: string, { method }: RequestInit) => {
        if (method === "GET") asked++;
        return new Promise((resolve) => {
          if (method === "GET") answerFull = (m) => resolve(json(m) ?? { ok: false, status: 500 });
          else answerPost = (m) => resolve(json(m));
        });
      });
    }
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function push(message: object): void {
    client.act({ kind: "page", rule: { rule: "o5" }, update: JSON.parse(JSON.stringify(message)) }, { overSocket });
  }
  const text = () => wrapper.querySelector("p")!.textContent;
  const rows = () => Array.from(wrapper.querySelectorAll("li"), (li) => li.textContent).join(" ");
  const form = () => wrapper.querySelector("form")!;
  const submit = async () => {
    form().requestSubmit(wrapper.querySelector("button"));
    await tick();
  };
  const answer = async (message: object) => {
    if (overSocket) push(message);
    else answerPost!(message);
    await tick();
  };
  const gets = async (message: object | null) => {
    answerFull(message);
    await tick();
  };
  const fullAnswer = (tree: object) => ({ tree, meta: { success: true, errors: {}, action: FULL_PAGE } });

  it.each([
    ["Merge", () => BROKEN],
    [
      "Patch",
      () => {
        jest.spyOn(client.nodeKeys, "update").mockImplementationOnce(() => {
          throw new Error("no");
        });
        return { 0: [["u", "a", { 1: "new a" }]], 1: "after" };
      },
    ],
  ])("in %s asks for the full page, and the form gets its own answer", async (_, update) => {
    const other = wrapper.querySelector("input")!;
    await submit();
    expect(form().getAttribute("aria-busy")).toBe("true");
    await answer({ tree: update(), meta: saved });
    push({ tree: { 0: [["u", "b", { 1: "new b" }]] } }); // from another person
    expect(asked).toBe(1);
    expect([text(), rows(), events]).toEqual(["one", "a b", []]);
    expect(form().getAttribute("aria-busy")).toBe("true");

    other.value = "typed";
    await gets(fullAnswer(full("after", row("a", "new a"), row("b", "new b"))));
    expect([text(), rows()]).toEqual(["after", "new a new b"]);
    expect(events).toEqual(["lvt:done save", "lvt:success save", "lvt:updated save", "lvt:updated"]);
    expect(form().hasAttribute("aria-busy")).toBe(false);

    push({ tree: { 1: "next" } });
    expect([text(), asked]).toEqual(["next", 1]);
  });

  it("gives one error when the full page does not come, and tries again after an action", async () => {
    await submit();
    await answer({ tree: BROKEN, meta: saved });
    await gets(null);
    expect(events).toEqual(["lvt:done save", "lvt:success save", "lvt:updated save", "lvt:error update_failed"]);
    expect(form().hasAttribute("aria-busy")).toBe(false);

    push({ tree: { 1: "push" } });
    expect([asked, text()]).toEqual([1, "one"]);

    events = [];
    await submit();
    await answer({ tree: { 1: "two" }, meta: saved });
    expect(asked).toBe(2);
    await gets(fullAnswer(full("two", row("c"))));
    expect([text(), rows()]).toEqual(["two", "c"]);
    expect(events).toEqual(["lvt:done save", "lvt:success save", "lvt:updated save"]);
  });

  it("gives one error when the full page fails too", async () => {
    push({ tree: BROKEN });
    jest.spyOn(client.nodeKeys, "update").mockImplementation(() => {
      throw new Error("always");
    });
    await gets(fullAnswer(full("two")));
    push({ tree: BROKEN });
    push({ tree: full("three") });
    expect([asked, events]).toEqual([1, ["lvt:error update_failed"]]);
  });

  it("a new element of a failed update gets its handlers", async () => {
    const morph = jest.spyOn(client.rangeDomApplier, "pruneEmptied").mockImplementationOnce(() => {
      throw new Error("after the morph");
    });
    push({ tree: { 1: { s: ["<button id='late' lvt-el:addClass:on:mouseenter='hot'>", "</button>"], 0: "x" } } });
    expect(morph).toHaveBeenCalled();
    const tree: any = full("");
    tree[1] = { s: ["<button id='late' lvt-el:addClass:on:mouseenter='hot'>", "</button>"], 0: "x" };
    await gets(fullAnswer(tree));
    wrapper.querySelector("#late")!.dispatchEvent(new MouseEvent("mouseenter"));
    expect(wrapper.querySelector("#late")!.className).toBe("hot");
  });

  if (overSocket) {
    it("asks again after a second when the server limits the messages", () => {
      jest.useFakeTimers();
      push({ tree: BROKEN });
      push({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" }, action: FULL_PAGE } });
      expect([asked, events]).toEqual([1, []]);
      jest.advanceTimersByTime(1000);
      expect(asked).toBe(2);
    });

    describe("a form that posts over HTTP", () => {
      let answerFile: (message: object) => Promise<void>;
      beforeEach(async () => {
        (globalThis.fetch as jest.Mock).mockImplementation(
          () => new Promise((resolve) => (answerFile = async (m) => {
              resolve(json(m));
              await tick();
            }))
        );
        const submission = client.formLifecycleManager.setActiveSubmission(form(), null, null);
        client.sendHTTPMultipart(form(), "save", new FormData(form()), submission);
        await tick();
        events = [];
      });
      const once = () =>
        jest.spyOn(client.nodeKeys, "update").mockImplementationOnce(() => {
          throw new Error("no");
        });
      const all = ["lvt:done save", "lvt:success save", "lvt:updated save"];

      it("shows its result after the full page, when its answer fails", async () => {
        once();
        await answerFile({ tree: { 1: "file saved" }, meta: saved });
        expect([asked, text(), events]).toEqual([1, "one", []]);
        await gets(fullAnswer(full("one", row("a"))));
        expect([text(), rows(), events]).toEqual(["file saved", "a", all]);
        expect(asked).toBe(1);
      });

      it("shows its result after the full page, when another update failed before", async () => {
        push({ tree: BROKEN });
        await answerFile({ tree: { 1: "file saved" }, meta: saved });
        await gets(fullAnswer(full("one", row("a"))));
        expect([text(), events]).toEqual(["file saved", ["lvt:updated", ...all]]);
      });

      it("opens, also when its answer never fits, and the page is the one of the socket", async () => {
        await answerFile({ tree: BROKEN, meta: saved });
        await gets(fullAnswer(full("two", row("a"))));
        expect(asked).toBe(2);
        await gets(fullAnswer(full("two", row("a"))));
        expect([asked, text(), events]).toEqual([2, "two", all]);
      });

      // Core v0.39.12 compares its answer with a different page than the one of the socket.
      it("shows its texts after a second, when the socket is dead", async () => {
        jest.useFakeTimers();
        const bad = { success: false, errors: { title: "bad" }, action: "save" };
        void answerFile({ tree: { 0: [["u", "unknown", { 1: "x" }]], 1: "bad title" }, meta: bad });
        await jest.advanceTimersByTimeAsync(900);
        expect([asked, text(), events]).toEqual([1, "one", []]);
        await jest.advanceTimersByTimeAsync(200);
        expect([text(), events]).toEqual(["bad title", ["lvt:done save", "lvt:error save", "lvt:updated save"]]);
        expect(form().hasAttribute("aria-busy")).toBe(false);
        jest.useRealTimers();
        // The full page comes after all. It does not have the text of the answer.
        await gets(fullAnswer(full("one", row("a"))));
        expect([text(), rows(), events.slice(3)]).toEqual(["bad title", "a", ["lvt:updated"]]);
      });

      it("opens after a new connection", async () => {
        once();
        await answerFile({ tree: { 1: "file saved" }, meta: saved });
        client.formLifecycleManager.connectionLost();
        client.repair.reconnect();
        client.resetSessionState();
        expect(events).toEqual([]);
        push({ tree: full("new") });
        expect([text(), events]).toEqual(["file saved", ["lvt:updated", ...all]]);
      });
    });

    it("a second form does not get the reply of the first one", async () => {
      await submit();
      push({ tree: BROKEN, meta: saved });
      const input = wrapper.querySelector("input")!;
      input.value = "typed";
      await submit();
      await gets(fullAnswer(full("after", row("a"))));
      expect([input.value, form().getAttribute("aria-busy"), events]).toEqual(["typed", "true", ["lvt:updated save"]]);
      push({ tree: {}, meta: { success: false, errors: { title: "bad" }, action: "save" } });
      expect(form().hasAttribute("aria-busy")).toBe(false);
      expect(events).toEqual(["lvt:updated save", "lvt:done save", "lvt:error save", "lvt:updated save"]);
    });

    it("a new connection repairs the page too", () => {
      push({ tree: BROKEN });
      client.repair.reconnect();
      client.resetSessionState();
      push({ tree: full("new") });
      push({ tree: { 1: "newer" } });
      expect([text(), asked]).toEqual(["newer", 1]);
    });
  }

  it("the loading bar goes when the client gives up", async () => {
    client.loadingIndicator.enablePerActionIndicator(0);
    await submit();
    await tick();
    const bar = () => client.loadingIndicator.pendingCount;
    expect(bar()).toBe(1);
    await answer({ tree: BROKEN, meta: saved });
    await gets(null);
    expect(bar()).toBe(0);
  });

  it("the parts of an upload are no reason to ask again", async () => {
    push({ tree: BROKEN });
    await gets(null);
    client.send({ action: "upload_chunk" });
    push({ tree: { 1: "push" } });
    expect(asked).toBe(1);
  });

  if (!overSocket) {
    it("goes to the page to which the server sends it", async () => {
      const go = jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ...(json({ tree: { s: ["<h1>Log in</h1>"] } }) as object),
        redirected: true,
        url: "http://localhost/login",
      });
      push({ tree: BROKEN });
      await tick();
      expect(go).toHaveBeenCalledWith("http://localhost/login");
      expect([text(), events]).toEqual(["one", []]);
    });

    it("takes only the answer to the last request", async () => {
      push({ tree: BROKEN });
      const late = answerFull;
      push({ tree: full("two") }); // another answer repairs the page
      push({ tree: BROKEN });
      late({ tree: full("old") });
      await tick();
      expect(text()).toBe("two");
      await gets({ tree: full("three") });
      expect([asked, text()]).toEqual([2, "three"]);
    });
  }

  it("updateDOM says it, and takes the full tree after it", () => {
    expect(client.updateDOM(wrapper, BROKEN)).toMatchObject({ ok: false, failed: { stage: "merge" } });
    expect(client.updateDOM(wrapper, full("two", row("c")))).toEqual({ ok: true, y: [], z: [expect.anything()] });
    expect([text(), rows()]).toEqual(["two", "c"]);
  });
});
