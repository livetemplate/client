/**
 * How each action ends, which reply opens the form that waits, and what an answer
 * over HTTP does that arrives after the answer to a later request.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { errorParts, FULL_PAGE, Repair, type Reply } from "../state/repair";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const STATICS = [
  `<button id="more" name="more" value="10">More</button><form name="save"><fieldset><input name="note">` +
    `<input name="pin" data-lvt-redact="pin"><button>Save</button></fieldset></form><em>`,
  "</em><p>",
  "</p>",
];
const full = (text: string, error: unknown = "") => ({ s: STATICS, 0: error, 1: text });
const error = (text: string) => ({ s: ["<small>", "</small>"], 0: text });
const ok = (action?: string) => ({ success: true, errors: {}, action });
const refused = (action: string, errors: object = { note: "no" }) => ({ success: false, errors, action });
/** An update that Merge cannot do. */
const BROKEN = { 7: "no such slot" };

describe("the end of an action", () => {
  let client: any;
  let wrapper: HTMLElement;
  let events: string[];
  let ends: any[];

  const tick = () => new Promise((done) => setTimeout(done, 2));
  const find = <T extends HTMLElement>(selector: string) => wrapper.querySelector<T>(selector)!;
  const form = () => find<HTMLFormElement>("form");
  const note = () => find<HTMLInputElement>("input[name=note]");
  const socket = () => mockSockets[mockSockets.length - 1];
  const sent = () => socket().sent.map((text) => JSON.parse(text));
  const receive = (message: object) => client.receive(JSON.stringify(message));
  const result = () => ends.map(({ n, result }) => [n, result]);
  const submit = (text = "typed") => {
    note().value = text;
    form().dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: form().querySelector("button") })
    );
  };
  const waits = () => form().getAttribute("aria-busy") === "true" && find<HTMLFieldSetElement>("fieldset").disabled;
  /** The page sends a copy of each message, so the client does not know its form. */
  const sendCopies = () => {
    const send = client.send.bind(client);
    client.send = (message: any) => send({ ...message });
  };

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    localStorage.clear();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "action-end");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    ends = [];
    const ended = client.actionEnded.bind(client);
    client.actionEnded = (end: any) => {
      ends.push(end);
      ended(end);
    };
    const connecting = client.connect();
    await tick();
    socket().simulateOpen();
    await connecting;
    receive({ tree: full("one"), meta: { success: true, errors: {} } });
    events = [];
    for (const type of ["lvt:done", "lvt:success", "lvt:error", "lvt:updated"]) {
      wrapper.addEventListener(type, (e: any) => events.push([type, e.detail?.action].join(" ").trim()), true);
    }
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  describe("has what the message had", () => {
    it("of a form, with its element, and without the text of a private field", () => {
      find<HTMLInputElement>("input[name=pin]").value = "1234";
      submit();
      receive({ tree: {}, meta: ok("save"), answers: 1 });
      expect(ends).toEqual([
        {
          n: 1, result: "accepted", action: "save", over: "socket", submission: 1, element: form(),
          data: { note: "typed", pin: { redacted: true, field: "pin" } },
        },
      ]);
      expect(ends[0].element).toBe(form());
    });

    it("of a form that goes as multipart", async () => {
      const data = new FormData(form());
      data.append("tag", "a");
      data.append("tag", "b");
      (globalThis.fetch as jest.Mock).mockRejectedValue(new TypeError("no"));
      client.sendHTTPMultipart(form(), "save", data);
      await tick();
      expect(ends).toMatchObject([{ n: 1, result: "lost", action: "save", over: "request", data: { note: "", tag: ["a", "b"] } }]);
      expect(ends[0].element).toBe(form());
    });

    it("of a multipart form with many fields, without reading them all for each one", async () => {
      const data = new FormData();
      for (let i = 0; i < 300; i++) data.append(`f${i % 200}`, `${i}`);
      const getAll = jest.spyOn(FormData.prototype, "getAll");
      client.sendHTTPMultipart(form(), "save", data);
      expect(getAll.mock.calls.length).toBeLessThan(10);
      await tick();
      expect(ends[0].data).toMatchObject({ f0: ["0", "200"], f199: "199" });
    });

    it("also if the page changes the message later, and its element if the same message goes again", () => {
      const button = find("#more");
      const message = { action: "more", data: { value: 1 } };
      client.passOn(message, { element: button });
      message.data.value = 2;
      client.send(message);
      receive({ tree: {}, meta: ok("more"), answers: 1 });
      receive({ tree: {}, meta: ok("more"), answers: 2 });
      expect(ends.map((e) => [e.data.value, e.element === button])).toEqual([[1, true], [2, true]]);
    });

    it("without an element if the page sends a copy", () => {
      sendCopies();
      find("#more").click();
      receive({ tree: {}, meta: ok("more"), answers: 1 });
      expect(ends).toEqual([{ n: 1, result: "accepted", action: "more", over: "socket", data: { value: "10" } }]);
    });
  });

  describe("that the user did not ask for", () => {
    const automatic = (...numbers: number[]) => numbers.map((n) => client.actions.isAutomatic(n));

    it("is known by its number, also for a later result", () => {
      client.passOn({ action: "change", data: { note: "a" } }, { automatic: true }); // as sendAct sends a save
      find("#more").click();
      submit();
      client.observerManager.context.send({ action: "load_more" });
      client.uploadHandler.sendMessage({ action: "upload_complete" });
      expect(automatic(1, 2, 3, 4, 5)).toEqual([true, false, false, true, true]);
      receive({ tree: {}, meta: ok("upload_complete"), answers: 5 });
      expect(automatic(1, 2, 3, 4, 5)).toEqual([true, false, false, true, true]);
      expect(ends[0]).toMatchObject({ n: 1, result: "lost", automatic: true });
    });

    it("is known if the page sends a copy, and for the end of an upload over HTTP", async () => {
      sendCopies();
      client.passOn({ action: "change", data: { note: "a" } }, { automatic: true }); // as sendAct sends a save
      void client.postUploadCompleteHTTP({}).catch(() => {});
      expect(automatic(1, 2)).toEqual([true, true]);
      await tick();
    });
  });

  describe("without an answer", () => {
    it("is lost when the reply to a later action arrives, and its form opens with its text", () => {
      submit();
      find("#more").click();
      receive({ tree: {}, meta: ok("more"), answers: 2 });
      expect(result()).toEqual([[1, "lost"], [2, "accepted"]]);
      expect([waits(), note().value, events]).toEqual([false, "typed", ["lvt:updated more"]]);
    });

    it("is lost when the socket closes, and its form opens with its text", () => {
      submit();
      socket().close();
      expect(result()).toEqual([[1, "lost"]]);
      expect([waits(), note().value, events]).toEqual([false, "typed", []]);
    });

    it("is lost in the queue of a connect that fails, and its form opens with its text", async () => {
      let fail!: (reason: Error) => void;
      jest.spyOn(client.webSocketManager, "connect").mockReturnValue(new Promise((_, reject) => (fail = reject)));
      const connecting = client.connect();
      submit();
      find("#more").click();
      expect([client.actions.isOpen(1), client.actions.isOpen(2), waits()]).toEqual([true, true, true]);
      fail(new Error("no"));
      await expect(connecting).rejects.toThrow("no");
      expect(ends).toMatchObject([{ n: 1, result: "lost", over: "queue", data: { note: "typed" } }, { n: 2, result: "lost" }]);
      expect([waits(), note().value]).toEqual([false, "typed"]);
      expect(events).toEqual(["lvt:done save", "lvt:error save", "lvt:updated save"]);
    });
  });

  /** The template of core failed, so the message has no page. */
  describe("and an error without a page", () => {
    const TEXT = "An error occurred rendering the page. Please try again.";
    const failure = (answers?: number) => ({ type: "error", code: "render", message: TEXT, answers });
    let details: any[];
    let html: string;

    beforeEach(() => {
      client.loadingIndicator.enablePerActionIndicator(0);
      details = [];
      wrapper.addEventListener("lvt:error", (e: any) => details.push(e.detail));
      html = find("p").outerHTML;
    });

    it("ends the action that waits for it, opens its form with its text, and changes nothing", () => {
      submit();
      expect([waits(), client.loadingIndicator.pendingCount]).toEqual([true, 1]);
      let onForm: any;
      form().addEventListener("lvt:error", (e: any) => (onForm = e.detail));
      receive(failure(1));
      expect(details).toEqual([{ code: "render", message: TEXT, answers: 1, errors: { _general: TEXT } }]);
      expect(result()).toEqual([[1, "refused"]]);
      expect([waits(), note().value, client.loadingIndicator.pendingCount]).toEqual([false, "typed", 0]);
      expect(events).toEqual(["lvt:error", "lvt:done save", "lvt:error save", "lvt:updated save"]);
      expect(onForm).toEqual({ success: false, errors: { _general: TEXT }, action: "save" });
      expect(find("p").outerHTML).toBe(html);
      receive({ tree: { 1: "two" } });
      expect(find("p").textContent).toBe("two");
    });

    it("ends an action without a form, such as load_more", () => {
      client.send({ action: "load_more" });
      receive(failure(1));
      expect([result(), events]).toEqual([[[1, "refused"]], ["lvt:error", "lvt:updated load_more"]]);
    });

    it.each([
      ["a push", undefined],
      ["the later result of an action that ended", 1],
    ])("of %s ends nothing", (_, answers) => {
      find("#more").click();
      receive({ tree: {}, meta: ok("more"), answers: 1 });
      submit();
      events.length = ends.length = 0;
      receive(failure(answers));
      expect(details).toEqual([{ code: "render", message: TEXT, answers, errors: { _general: TEXT } }]);
      expect([ends, events, waits(), client.loadingIndicator.pendingCount]).toEqual([[], ["lvt:error"], true, 1]);
    });

    it("does not replace the result of a reply that waits for the full page", () => {
      submit();
      receive({ tree: BROKEN, meta: ok("save"), answers: 1 });
      receive(failure(1));
      expect(ends).toEqual([]);
      receive({ tree: full("two"), meta: ok(FULL_PAGE) });
      expect(result()).toEqual([[1, "accepted"]]);
    });
  });

  describe("whose reply waits for the full page", () => {
    beforeEach(() => {
      submit();
      find("#more").click();
      receive({ tree: BROKEN, meta: ok("save"), answers: 1 });
      expect(ends).toEqual([]);
    });

    it.each([
      ["the socket closes", () => socket().close()],
      ["the tab connects again", () => void client.performVisibilityReconnect()],
    ])("keeps its own result when %s, and the form gets it", (_, close) => {
      close();
      expect(result()).toEqual([[1, "accepted"], [2, "lost"]]);
      expect([waits(), note().value]).toEqual([false, ""]);
      expect(events).toEqual(["lvt:done save", "lvt:success save", "lvt:updated save"]);
    });

    it("ends after the full page, before a later one", () => {
      receive({ tree: { 1: "more" }, meta: refused("more"), answers: 2 });
      receive({ tree: full("two"), meta: ok(FULL_PAGE) });
      expect(result()).toEqual([[1, "accepted"], [2, "refused"]]);
    });
  });

  describe("with an older core, which gives no number", () => {
    it("ends the oldest action with the name of the reply", () => {
      for (const action of ["a", "b", "a", "b"]) client.send({ action });
      receive({ tree: {}, meta: ok("b") });
      expect(result()).toEqual([[1, "lost"], [2, "accepted"]]);
      receive({ tree: {}, meta: refused("b") });
      expect(result().slice(2)).toEqual([[3, "lost"], [4, "refused"]]);
    });

    it("gives two replies with one name to two actions, also if both wait for the full page", () => {
      for (const action of ["a", "a"]) client.send({ action });
      receive({ tree: BROKEN, meta: refused("a") });
      receive({ tree: {}, meta: ok("a") });
      receive({ tree: full("two"), meta: ok(FULL_PAGE) });
      expect(result()).toEqual([[1, "refused"], [2, "accepted"]]);
    });

    it("ends nothing with a reply without a name", () => {
      submit();
      receive({ tree: {}, meta: ok() });
      expect([ends, waits()]).toEqual([[], true]);
      receive({ tree: {}, meta: ok("save") });
      expect([result(), waits(), note().value]).toEqual([[[1, "accepted"]], false, ""]);
    });
  });

  it("a refused ping opens no form if the core gives numbers", () => {
    client.send({ action: "a" });
    receive({ tree: {}, meta: ok("a"), answers: 1 });
    submit();
    receive({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" } } });
    expect(waits()).toBe(true);
  });

  describe("the form", () => {
    it("opens only with the reply to its submit, also if another action has its name", () => {
      submit();
      client.send({ action: "save", data: {} });
      receive({ tree: { 1: "result" }, answers: 1 });
      expect([waits(), note().value]).toEqual([true, "typed"]);
      receive({ tree: {}, meta: ok("save"), answers: 1 });
      expect([waits(), note().value]).toEqual([false, ""]);
      submit("next");
      receive({ tree: {}, meta: ok("save"), answers: 2 });
      expect([waits(), note().value]).toEqual([true, "next"]);
      expect(events.filter((e) => e.startsWith("lvt:done"))).toHaveLength(1);
    });

    it.each([
      ["a reply", () => receive({ tree: {}, meta: ok("save"), answers: 2 }), ""],
      ["a reply of an older core", () => receive({ tree: {}, meta: ok("save") }), ""],
      ["a closed socket", () => socket().close(), "typed"],
    ])("opens with %s when the page sent a copy of its message", (_, end, text) => {
      sendCopies();
      find("#more").click();
      submit();
      receive({ tree: {}, meta: ok("more"), answers: 1 });
      expect(waits()).toBe(true);
      end();
      expect([waits(), note().value]).toEqual([false, text]);
    });

    it("opens when the page sent a copy that got lost", () => {
      sendCopies();
      submit();
      find("#more").click();
      receive({ tree: {}, meta: ok("more"), answers: 2 });
      expect([result(), waits(), note().value]).toEqual([[[1, "lost"], [2, "accepted"]], false, "typed"]);
    });

    it("opens when the page replaces send while the message waits in the queue, and then sends a copy", async () => {
      const connecting = client.connect();
      submit();
      sendCopies();
      await tick();
      socket().simulateOpen();
      await connecting;
      const [{ n }] = sent();
      expect([client.actions.isOpen(1), n]).toEqual([false, 2]);
      receive({ tree: {}, meta: ok("save"), answers: n });
      expect([result(), waits()]).toEqual([[[2, "accepted"]], false]);
    });

    it("opens with a refusal at the rate limit, which has a number and no name", () => {
      sendCopies();
      submit();
      receive({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" } }, answers: 1 });
      expect([waits(), note().value]).toEqual([false, "typed"]);
    });

    it("opens with the reply to its message, also if the page gave it a different name", () => {
      const send = client.send.bind(client);
      client.send = (message: any) => send({ ...message, action: `admin_${message.action}` });
      submit();
      find("#more").click();
      receive({ tree: {}, meta: ok("admin_save"), answers: 1 });
      expect([waits(), note().value]).toEqual([false, ""]);
      expect(ends[0]).toMatchObject({ n: 1, action: "admin_save", submission: 1, element: form() });
    });

    it("opens with the reply to its own message, not with one that the page sent beside it", () => {
      const send = client.send.bind(client);
      client.send = (message: any) => {
        send({ action: "seen" });
        send({ ...message });
      };
      submit();
      receive({ tree: {}, meta: ok("seen"), answers: 1 });
      expect([waits(), note().value]).toEqual([true, "typed"]);
      receive({ tree: {}, meta: ok("save"), answers: 2 });
      expect([waits(), note().value]).toEqual([false, ""]);
    });

    it("opens with the reply to its message when the page sends a copy later", () => {
      const send = client.send.bind(client);
      const later: (() => void)[] = [];
      client.send = (message: any) => later.push(() => send({ ...message }));
      submit();
      send({ action: "more" });
      later[0]();
      receive({ tree: {}, meta: ok("save"), answers: 2 });
      expect([waits(), note().value]).toEqual([false, ""]);
    });

    it("opens with its text at the next reply when the page does not send its message", () => {
      const send = client.send.bind(client);
      client.send = (message: any) => message.action === "save" || send(message);
      send({ action: "a" });
      receive({ tree: {}, meta: ok("a"), answers: 1 });
      submit();
      receive({ tree: { 1: "push" } });
      receive({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" } } });
      expect(waits()).toBe(true);
      find("#more").click();
      receive({ tree: {}, meta: ok("more"), answers: 2 });
      expect([waits(), note().value]).toEqual([false, "typed"]);
      expect(events).not.toContain("lvt:success more");
    });

    it("does not open with the reply to an earlier action with its name", () => {
      sendCopies();
      client.send({ action: "save", data: {} });
      submit();
      receive({ tree: {}, meta: ok("save"), answers: 1 });
      expect([waits(), note().value]).toEqual([true, "typed"]);
      receive({ tree: {}, meta: ok("save"), answers: 2 });
      expect([waits(), note().value]).toEqual([false, ""]);
    });

    it("does not open with the refusal of an earlier submit of the same form", () => {
      sendCopies();
      submit("one");
      submit("two");
      receive({ tree: {}, meta: refused("save"), answers: 1 });
      expect([waits(), events]).toEqual([true, ["lvt:updated save"]]);
      receive({ tree: {}, meta: ok("save"), answers: 2 });
      expect([waits(), note().value]).toEqual([false, ""]);
    });

    it("waits for its own reply while a second form waits too", () => {
      const other = document.createElement("form");
      other.name = "free";
      other.innerHTML = `<fieldset><input name="text"><button>Free</button></fieldset>`;
      find("p").append(other);
      const [mine, theirs] = [note(), other.querySelector("input")!];
      submit("A");
      theirs.value = "B";
      other.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      const busy = () => [form(), other].map((f) => f.getAttribute("aria-busy"));
      expect(busy()).toEqual(["true", "true"]);
      receive({ tree: {}, meta: ok("save"), answers: 1 });
      expect([busy(), mine.value, theirs.value]).toEqual([[null, "true"], "", "B"]);
      receive({ tree: {}, meta: refused("free"), answers: 2 });
      expect([busy(), theirs.value]).toEqual([[null, null], "B"]);
      expect(events).toEqual([
        "lvt:done save", "lvt:success save", "lvt:updated save", "lvt:done free", "lvt:error free", "lvt:updated free",
      ]);
    });

    it("opens with a refusal without a name after the client connects to an older core", async () => {
      client.send({ action: "a" });
      receive({ tree: {}, meta: ok("a"), answers: 1 });
      client.disconnect();
      const connecting = client.connect();
      await tick();
      socket().simulateOpen();
      await connecting;
      receive({ tree: full("one"), meta: ok() });
      submit();
      receive({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" } } });
      expect([waits(), note().value]).toEqual([false, "typed"]);
    });

    it("opens with a call of updateDOM that has a reply", () => {
      submit();
      client.updateDOM(wrapper, { 1: "two" }, ok("other"));
      expect([waits(), note().value]).toEqual([false, ""]);
    });
  });

  describe("over HTTP", () => {
    let posts: ((message: object | null) => Promise<void>)[];
    let gets: ((message: object | null) => Promise<void>)[];
    const text = () => [find("em").textContent, find("p").textContent];

    beforeEach(() => {
      posts = [];
      gets = [];
      client.useHTTP = true;
      (globalThis.fetch as jest.Mock).mockImplementation(
        (_url: string, { method }: RequestInit) =>
          new Promise((resolve, reject) =>
            method === "HEAD" ? resolve(new Response(null, { headers: { "X-LiveTemplate-WebSocket": "enabled" } })) : (method === "GET" ? gets : posts).push(async (message) => {
              if (message) resolve({ ok: true, headers: new Map(), text: async () => JSON.stringify(message) });
              else reject(new TypeError("Failed to fetch"));
              await tick();
            })
          )
      );
    });

    it("the form opens with the reply to a copy of its message, and after a failure", async () => {
      sendCopies();
      submit();
      await posts[0]({ tree: {}, meta: refused("save") });
      expect([waits(), note().value]).toEqual([false, "typed"]);
      submit("again");
      await posts[1](null);
      expect([waits(), note().value]).toEqual([false, "again"]);
    });

    it("the form opens when the action goes to another page", async () => {
      jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
      (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: true, redirected: true, url: "http://localhost/file", headers: new Map() });
      submit();
      await tick();
      expect([waits(), result()]).toEqual([false, [[1, "lost"]]]);
    });

    describe("an answer that comes after the answer to a later request", () => {
      it.each([
        ["changes", { 1: "old" }],
        ["a full tree", full("old")],
      ])("with %s does not change the page, and all else waits for the full page", async (_, tree) => {
        const use = jest.spyOn(client, "useReplies");
        submit();
        find("#more").click();
        await posts[1]({ tree: { 1: "new" }, meta: ok("more") });
        expect([text()[1], gets.length]).toEqual(["new", 0]);
        await posts[0]({ tree, meta: ok("save"), reset: ["note"] });
        expect([text()[1], gets.length, waits(), result()]).toEqual(["new", 1, true, [[2, "accepted"]]]);

        use.mockClear();
        await gets[0]({ tree: full("newest") });
        expect([text()[1], waits(), note().value]).toEqual(["newest", false, ""]);
        expect(result()).toEqual([[2, "accepted"], [1, "accepted"]]);
        expect(use.mock.calls[0][0]).toMatchObject([{ answers: 1, reset: ["note"] }]);
        expect(events).toEqual(["lvt:updated more", "lvt:done save", "lvt:success save", "lvt:updated save"]);
        expect([gets.length, posts.length]).toEqual([1, 2]);
      });

      it("shows its errors in the full page, and nothing else that is old", async () => {
        submit();
        find("#more").click();
        await posts[1]({ tree: { 1: "new" }, meta: ok("more") });
        const errors = { note: `Use "a" & 'b'` };
        await posts[0]({ tree: { 0: error("Use &#34;a&#34; &amp; &#39;b&#39;"), 1: "old" }, meta: refused("save", errors) });
        await gets[0]({ tree: full("new") });
        expect(text()).toEqual([`Use "a" & 'b'`, "new"]);
        expect([waits(), note().value, result()]).toEqual([false, "typed", [[2, "accepted"], [1, "refused"]]]);
      });

      it("waits for the full page also if core made it last, because its data are older", async () => {
        submit();
        find("#more").click();
        await posts[1]({ tree: { 1: "new" }, meta: ok("more"), order: 1 });
        await posts[0]({ tree: { 1: "old" }, meta: ok("save"), order: 2 });
        expect([text()[1], gets.length, waits()]).toEqual(["new", 1, true]);
        await gets[0]({ tree: full("newest") });
        expect([text()[1], waits()]).toEqual(["newest", false]);
      });

      describe("of a form and its file", () => {
        const upload = () => void client.postUploadMultipart(new FormData());

        it("comes on the page if core made it last", async () => {
          upload();
          submit();
          await posts[1]({ tree: { 1: "form" }, meta: ok("save"), order: 1 });
          await posts[0]({ tree: { 0: "file", 1: "" }, meta: ok("upload_doc_complete"), order: 2 });
          expect([text(), gets.length, waits()]).toEqual([["file", ""], 0, false]);
        });

        it("comes on the page also with an older core, which gives no order", async () => {
          upload();
          submit();
          await posts[1]({ tree: { 1: "form" }, meta: ok("save") });
          await posts[0]({ tree: { 0: "file", 1: "" }, meta: ok("upload_doc_complete") });
          expect([text(), gets.length, waits()]).toEqual([["file", ""], 0, false]);
        });

        it.each([
          ["changes", { 0: "file" }],
          ["a full tree", full("file", "file")],
        ])("with %s, the page shows both in the order of core, without the full page", async (_, tree) => {
          upload();
          submit();
          await posts[1]({ tree: { 1: "form" }, meta: ok("save"), order: 2, title: "form" });
          await posts[0]({ tree, meta: ok("upload_doc_complete"), order: 1, title: "file" });
          expect([text(), document.title, gets.length, waits()]).toEqual([["file", "form"], "form", 0, false]);
          expect(result()).toEqual([[2, "accepted"], [1, "accepted"]]);
        });

        it("and a second file, also with the errors of the form", async () => {
          submit();
          upload();
          upload();
          await posts[2]({ tree: { 1: "c" }, meta: ok("c"), order: 3 });
          await posts[1]({ tree: { 0: "", 1: "b" }, meta: ok("b"), order: 2 });
          expect(text()).toEqual(["", "c"]);
          await posts[0]({ tree: { 0: error("too short") }, meta: refused("save", { note: "too short" }), order: 1 });
          expect([text(), gets.length, waits()]).toEqual([["too short", "c"], 0, false]);
        });

        it("asks for the full page if the changes do not fit together, or a later action is on the page", async () => {
          submit();
          upload();
          await posts[1]({ tree: { 1: "file" }, meta: ok("file"), order: 2 });
          await posts[0]({ tree: { 7: "?" }, meta: ok("save"), order: 1 });
          expect([text(), gets.length, waits()]).toEqual([["", "file"], 1, true]);
          await gets[0]({ tree: full("newest") });
          expect([text(), waits()]).toEqual([["", "newest"], false]);

          submit();
          upload();
          find("#more").click();
          await posts[3]({ tree: { 1: "file" }, meta: ok("file"), order: 4 });
          await posts[4]({ tree: { 1: "more" }, meta: ok("more"), order: 5 });
          await posts[2]({ tree: { 1: "old" }, meta: ok("save"), order: 3 });
          expect([text()[1], gets.length, waits()]).toEqual(["more", 2, true]);
        });
      });

      it("shows its errors from a full tree too", async () => {
        submit();
        find("#more").click();
        await posts[1]({ tree: { 1: "new" }, meta: ok("more") });
        await posts[0]({ tree: full("old", error("too short")), meta: refused("save", { note: "too short" }) });
        await gets[0]({ tree: full("new") });
        expect(text()).toEqual(["too short", "new"]);
      });

      it("keeps the errors that the later answer brought", async () => {
        find("#more").click();
        submit();
        await posts[1]({ tree: { 0: error("too short") }, meta: refused("save", { note: "too short" }) });
        await posts[0]({ tree: { 1: "old" }, meta: ok("more") });
        await gets[0]({ tree: full("new") });
        expect(text()).toEqual(["too short", "new"]);
        expect(events.filter((e) => e === "lvt:updated save")).toHaveLength(1);
        expect(result()).toEqual([[2, "refused"], [1, "accepted"]]);
      });

      it("asks again when the full page is on its way, because that one can be older", async () => {
        for (const action of ["a", "b", "c"]) client.send({ action, data: {} });
        await posts[2]({ tree: { 1: "c" }, meta: ok("c") });
        await posts[1]({ tree: { 1: "b" }, meta: ok("b") });
        await posts[0]({ tree: full("a"), meta: ok("a") });
        expect([gets.length, text()[1]]).toEqual([2, "c"]);
        await gets[0]({ tree: full("too old") });
        expect(text()[1]).toBe("c");
        await gets[1]({ tree: full("all") });
        expect([text()[1], result()]).toEqual(["all", [[3, "accepted"], [2, "accepted"], [1, "accepted"]]]);
      });

      it("still ends and opens its form when the full page does not come", async () => {
        submit();
        find("#more").click();
        await posts[1]({ tree: { 1: "new" }, meta: ok("more") });
        await posts[0]({ tree: { 1: "old" }, meta: ok("save") });
        await gets[0](null);
        expect([text()[1], waits(), result()]).toEqual(["new", false, [[2, "accepted"], [1, "accepted"]]]);
      });

      it("is not late after a request that failed", async () => {
        for (const action of ["a", "b"]) client.send({ action, data: {} });
        await posts[1](null);
        await posts[0]({ tree: { 1: "a" }, meta: ok("a") });
        expect([text()[1], gets.length]).toEqual(["a", 0]);
      });

      it("while the socket is open, the page has both, and the later one wins", async () => {
        client.useHTTP = false;
        client.sendHTTPMultipart(form(), "one", new FormData());
        client.sendHTTPMultipart(form(), "two", new FormData());
        await posts[1]({ tree: { 1: "two" }, meta: ok("two") });
        await posts[0]({ tree: { 0: "from one", 1: "one" }, meta: ok("one") });
        expect(text()).toEqual(["", "two"]);
        expect(sent().map(({ action }) => action)).toEqual([FULL_PAGE]);
        receive({ tree: full("of the socket"), meta: ok(FULL_PAGE) });
        expect(text()).toEqual(["from one", "two"]);
        expect(result()).toEqual([[2, "accepted"], [1, "accepted"]]);
        expect(events.filter((e) => e === "lvt:updated two")).toHaveLength(1);
      });

      it("with the socket open, an answer of an earlier time does not come again", async () => {
        client.useHTTP = false;
        const both = async (first: number, tree: object) => {
          for (const name of ["a", "b"]) client.sendHTTPMultipart(form(), name, new FormData());
          await posts[first + 1]({ tree, meta: ok("b") });
          await posts[first]({ tree: {}, meta: ok("a") });
          receive({ tree: full("of the socket"), meta: ok(FULL_PAGE) });
        };
        await both(0, { 0: "first" });
        expect(text()).toEqual(["first", "of the socket"]);
        await both(2, { 1: "second" });
        expect(text()).toEqual(["", "second"]);
      });

      it("the page of a new socket stays, also if the transport connects again itself", async () => {
        client.useHTTP = false;
        for (const name of ["a", "b"]) client.sendHTTPMultipart(form(), name, new FormData());
        await posts[1]({ tree: { 1: "b" }, meta: ok("b") });
        await posts[0]({ tree: { 1: "a" }, meta: ok("a") });
        socket().close();
        receive({ tree: full("connected"), meta: ok() });
        expect([text()[1], result()]).toEqual(["connected", [[2, "accepted"], [1, "accepted"]]]);
      });

      it("a new connection has the newer page, and the late answer only ends", async () => {
        for (const action of ["a", "b"]) client.send({ action, data: {} });
        await posts[1]({ tree: { 1: "b" }, meta: ok("b") });
        await posts[0]({ tree: { 1: "a" }, meta: ok("a") });
        client.repair.reconnect();
        client.useHTTP = false;
        receive({ tree: full("connected"), meta: ok() });
        expect([text()[1], result()]).toEqual(["connected", [[2, "accepted"], [1, "accepted"]]]);
      });
    });

    /** The transport connects again itself, and the new socket brings its first tree. */
    const reconnect = async (tree: object) => {
      client.useHTTP = false;
      const again = client.performVisibilityReconnect();
      await tick();
      socket().simulateOpen();
      await again;
      receive({ tree, meta: ok() });
    };

    it.each([
      ["changes", { 1: "one" }, { 1: "one" }],
      ["a full tree, and then no change", full("one"), {}],
    ])("a late answer from before a new connection does not bring %s back", async (_, second, first) => {
      submit();
      find("#more").click();
      await posts[1]({ tree: second, meta: ok("more") });
      await reconnect(full("one"));
      receive({ tree: { 1: "two" } });
      receive({ tree: { 1: "three" } });
      await posts[0]({ tree: first, meta: ok("save") });
      receive({ tree: full("three"), meta: ok(FULL_PAGE) });
      expect([text()[1], waits(), result()]).toEqual(["three", false, [[2, "accepted"], [1, "accepted"]]]);
    });

    it.each([
      ["an answer", { tree: { 1: "of the old page" }, meta: ok("save") }],
      ["a failure", null],
    ])("%s of a page that went away changes nothing", async (_, answer) => {
      submit();
      void client.postUploadCompleteHTTP({}).catch(() => {});
      client.disconnect();
      const connecting = client.connect();
      await tick();
      socket().simulateOpen();
      await connecting;
      receive({ tree: full("other page"), meta: ok() });
      events.length = 0;
      await posts[0](answer);
      await posts[1](answer);
      expect([text()[1], events, ends]).toEqual(["other page", [], []]);
    });

    describe("a redirect of a form with a file", () => {
      const send = () =>
        client.sendHTTPMultipart(form(), "save", new FormData(form()), client.formLifecycleManager.setActiveSubmission(form(), null, null));
      const answer = (response: object) =>
        (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: true, redirected: false, url: "http://localhost/test", ...response });
      const json = (message: object) => ({ headers: new Map([["Content-Type", "application/json"]]), text: async () => JSON.stringify(message) });
      const noContent = (headers: object) => ({ status: 204, headers: new Map(Object.entries(headers)) });
      let leave: jest.SpyInstance;

      beforeEach(() => {
        client.useHTTP = false;
        leave = jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
        history.replaceState(null, "", "/test");
        client.liveUrlOverride = "/test";
      });

      it("to a different page loads this page one time", async () => {
        answer(noContent({ "X-Lvt-Location": "./two?a=1" }));
        send();
        await tick();
        expect(leave.mock.calls).toEqual([["http://localhost/two?a=1"]]);
        expect([waits(), result()]).toEqual([false, [[1, "lost"]]]);
      });

      it.each([
        ["a header", { headers: new Map([["X-Lvt-Location", "/two"], ["X-Lvt-Done", "1"]]), text: async () => "" }],
        ["the body, because a proxy removed the header", { headers: new Map(), text: async () => '{"location":"/two","done":true}' }],
      ])("ends the form with success before the new page, with the address in %s", async (_, response) => {
        const events: string[] = [];
        const listen = (e: Event) => events.push(`${e.type} ${leave.mock.calls.length}`);
        for (const type of ["lvt:success", "lvt:done"]) document.addEventListener(type, listen, true);
        answer(response);
        send();
        await tick();
        for (const type of ["lvt:success", "lvt:done"]) document.removeEventListener(type, listen, true);
        expect(events).toEqual(["lvt:done 0", "lvt:success 0"]);
        expect(leave.mock.calls).toEqual([["http://localhost/two"]]);
        expect([waits(), result()]).toEqual([false, [[1, "accepted"]]]);
      });

      it("by a guard that refuses the form keeps its text", async () => {
        note().value = "typed";
        answer({ headers: new Map(), text: async () => '{"location":"/login","done":false}' });
        send();
        await tick();
        expect([leave.mock.calls, note().value, result()]).toEqual([[["http://localhost/login"]], "typed", [[1, "lost"]]]);
      });

      it("to a query of its own page gets the page over the socket", async () => {
        const before = [socket(), history.length];
        note().value = "typed";
        send();
        answer(noContent({ "X-Lvt-Done": "1", "X-Lvt-Address": "/test?tab=2#list" }));
        send();
        await tick();
        expect(location.href).toBe("http://localhost/test?tab=2#list");
        expect([leave.mock.calls.length, socket(), history.length]).toEqual([0, before[0], (before[1] as number) + 1]);
        expect([client.getLiveUrl(), waits()]).toEqual(["/test?tab=2", true]);
        receive({ tree: full("new"), meta: ok("save"), answers: 2 });
        expect(text()[1]).toBe("new");
      });

      it("with status 307 has its update on the socket", async () => {
        answer({ ...noContent({ "X-Lvt-Done": "1" }), redirected: true, url: "http://localhost/test?step=2" });
        send();
        await tick();
        expect([leave.mock.calls.length, waits(), location.href]).toEqual([0, true, "http://localhost/test"]);
        receive({ tree: { 1: "step 2" }, meta: ok("save"), answers: 1 });
        expect([text()[1], waits()]).toEqual(["step 2", false]);
      });

      it.each([
        ["a different page of an older core", "http://localhost/two", undefined, true],
        ["the same page of an older core", "http://localhost/test", undefined, false],
        ["the same page, which the browser had to load", "http://localhost/test", "abc.d", true],
      ])("shows %s, with a socket for this page", async (_, url, name, renews) => {
        const before = mockSockets.length;
        answer({ redirected: true, url, ...json({ tree: full("shown"), meta: { success: true, errors: {} }, page: name }) });
        send();
        await tick();
        expect([text()[1], location.href, leave.mock.calls.length]).toEqual(["shown", url, 0]);
        expect([mockSockets.length - before, waits()]).toEqual([renews ? 1 : 0, false]);
        if (renews) expect(socket().url).toMatch(name ? /\/test\?lvt-page=abc$/ : /\/two$/);
      });
    });

    it("a redirect of a page that went away does not leave the new one", async () => {
      const leave = jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
      let answer!: (response: object) => void;
      (globalThis.fetch as jest.Mock).mockReturnValue(new Promise((resolve) => (answer = resolve)));
      submit();
      client.disconnect();
      answer({ ok: true, redirected: true, url: "http://localhost/file", headers: new Map() });
      await tick();
      expect(leave).not.toHaveBeenCalled();
    });

    it("the client asks over HTTP when the socket closes while the full page is on its way", async () => {
      client.useHTTP = false;
      client.sendHTTPMultipart(form(), "save", new FormData(form()), client.formLifecycleManager.setActiveSubmission(form(), null, null));
      receive({ tree: BROKEN });
      await posts[0]({ tree: { 1: "saved" }, meta: ok("save") });
      expect([waits(), gets.length]).toEqual([true, 0]);
      socket().close();
      await tick();
      expect(gets).toHaveLength(1);
      await gets[0]({ tree: full("saved") });
      expect([text()[1], waits(), result()]).toEqual(["saved", false, [[1, "accepted"]]]);
    });

    it("an answer over HTTP shows again after a push broke the page and the socket closed", async () => {
      client.useHTTP = false;
      receive({ tree: BROKEN });
      socket().close();
      await tick();
      submit();
      await posts[0]({ tree: { 1: "saved" }, meta: ok("save") });
      expect([text()[1], waits()]).toEqual(["one", true]);
      await gets[0]({ tree: full("saved") });
      find("#more").click();
      await posts[1]({ tree: { 1: "more" }, meta: ok("more") });
      expect([text()[1], waits(), gets.length]).toEqual(["more", false, 1]);
    });

    it("the failure of an earlier action with the name of the form does not open it", async () => {
      sendCopies();
      client.send({ action: "save", data: {} });
      submit();
      await posts[0](null);
      expect([waits(), events]).toEqual([true, []]);
      await posts[1]({ tree: {}, meta: ok("save") });
      expect(waits()).toBe(false);
    });

    it("an answer that fails shows its errors after the full page", async () => {
      submit();
      await posts[0]({ tree: { 0: error("too short"), ...BROKEN }, meta: refused("save", { note: "too short" }) });
      await gets[0]({ tree: full("new") });
      expect([text(), waits()]).toEqual([["too short", "new"], false]);
    });
  });
});

describe("the names of ctx.ResetField in a message that waits for the full page", () => {
  const page = (tree: object, action?: string): any => ({
    kind: "page",
    update: { tree, meta: action && { success: true, errors: {}, action } },
  });
  const reply = (r: Partial<Reply>): Reply => ({ submission: 0, ...r });

  it("come after it, in the sequence of the messages, also from a push", () => {
    const used: Reply[] = [];
    const repair = new Repair({ ask: () => {}, use: (r) => used.push(...r), showRest: () => {}, gaveUp: () => {} });
    const [saved, push] = [reply({ answers: 1, reset: ["a"] }), reply({ reset: ["b"] })];
    expect(repair.took(false, saved)).toEqual([]);
    expect(repair.takes(page({}), push)).toBe(false);
    expect(repair.took(true, reply({ meta: { success: true, errors: {}, action: FULL_PAGE } }))).toEqual([saved, push]);
    expect(used).toEqual([]);
  });

  it("count now if the socket closes", () => {
    const used: Reply[] = [];
    const repair = new Repair({ ask: () => {}, use: (r) => used.push(...r), showRest: () => {}, gaveUp: () => {} });
    const [push, overHTTP] = [reply({ reset: ["b"] }), reply({ message: page({}) })];
    repair.took(false, push);
    repair.takes(page({}), overHTTP);
    repair.closed();
    expect(used).toEqual([push]);
    expect(repair.took(true, reply({}))).toEqual([overHTTP, reply({})]);
  });
});

describe("errorParts", () => {
  const s = ["<b>", "</b>"];
  it.each([
    ["a text", { 0: "bad", 1: "old" }, { 0: "", 1: "new" }, { 0: "bad" }],
    ["a deep part", { 1: { 0: { 0: "bad", 1: "old" } } }, { 0: "", 1: { s, 0: { s, 0: "", 1: "" } } }, { 1: { 0: { 0: "bad" } } }],
    ["a part with new HTML", { 0: { s, 0: "bad" } }, { 0: { s: ["<i>", "</i>"], 0: "x" } }, { 0: { s, 0: "bad" } }],
    ["a list of errors that was empty", { 0: { s, d: [{ 0: "bad" }] } }, { 0: { s, d: [] } }, { 0: { s, d: [{ 0: "bad" }] } }],
    ["not a list with rows", { 0: { s, d: [{ 0: "bad" }] } }, { 0: { s, d: [{ 0: "row" }] } }, undefined],
    ["not the operations of a list", { 0: [["a", [{ 0: "bad" }]]] }, { 0: { s, d: [] } }, undefined],
    ["not a slot that the page does not have", { 4: "bad" }, { 0: "" }, undefined],
    ["not a change of a part that the page does not have", { 0: { 0: "bad" } }, { 0: "" }, undefined],
    ["not an old text that only has the word", { 0: "bad", 1: "bad weather" }, { 0: "", 1: "sun" }, { 0: "bad" }],
    ["not a text that the page has, also if it is equal to an error", { 0: "bad", 1: "bad" }, { 0: "", 1: "sent" }, { 0: "bad" }],
    ["nothing without an error", { 0: "old" }, { 0: "new" }, undefined],
  ])("gives %s", (_, tree, shown, parts) => {
    expect(errorParts(tree as any, shown as any, ["bad", ""])).toEqual(parts);
  });
});
