/**
 * The number of an action: which messages have one, and when the client counts an
 * action as ended. Also what the values of a form are in a message.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const PAGE =
  `<form name="save"><input name="note"><input type="hidden" name="big" value="12345678901234567890"><textarea name="yes">true</textarea>` +
  `<select name="size"><option value="1.50" selected></option></select><input type="checkbox" name="on" checked>` +
  `<button name="save" value="7" data-id="42">Save</button></form>` +
  `<input id="live" name="live" lvt-on:input="live" lvt-on:change="live" data-row="3"><button id="more" name="more" value="10" data-ok="true">More</button>` +
  `<i lvt-on:window:keydown="key" lvt-mod:throttle="1"></i><p>`;
const ok = (action?: string) => ({ success: true, errors: {}, action });

describe("the number of an action", () => {
  let client: any;
  let wrapper: HTMLElement;
  let connecting: Promise<void>;
  const tick = () => new Promise((done) => setTimeout(done, 2));
  const find = <T extends HTMLElement>(selector: string) => wrapper.querySelector<T>(selector)!;
  const sent = () => mockSockets[mockSockets.length - 1].sent.map((text) => JSON.parse(text));
  const receive = (message: object) => client.receive(JSON.stringify(message));
  const open = (...numbers: number[]) => numbers.map((n) => client.actions.isOpen(n));

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "action-number");
    wrapper.innerHTML = PAGE + "</p>";
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    connecting = client.connect();
    await tick();
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  async function connect(): Promise<void> {
    mockSockets[0].simulateOpen();
    await connecting;
    receive({ tree: { s: [PAGE, "</p>"], 0: "one" }, meta: { success: true, errors: {} } });
  }

  it("is in each action of the app, a link and the end of an upload", async () => {
    await connect();
    const pending = jest.fn();
    find("form").addEventListener("lvt:pending", (e) => pending((e as CustomEvent).detail));
    find("#more").click();
    find("form").dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    client.sendNavigate("/test?page=2");
    client.send({ action: "upload_complete", upload_name: "doc", entry_ids: ["e"] });
    expect(sent().map(({ action, n }) => [action, n])).toEqual([["more", 1], ["save", 2], ["__navigate__", 3], ["upload_complete", 4]]);
    expect(sent()[0]).toEqual({ action: "more", data: { value: "10", ok: "true" }, n: 1 });
    expect(pending.mock.calls[0][0]).not.toHaveProperty("n");
  });

  it("is not in a ping, a request for the full page and the other messages of an upload", async () => {
    await connect();
    client.heartbeatTick();
    client.askForFullPage();
    for (const action of ["upload_start", "upload_chunk", "cancel_upload"]) client.send({ action });
    expect(sent()).toHaveLength(5);
    for (const message of sent()) expect(message).not.toHaveProperty("n");
  });

  it("is new each time that a page sends the same message again", async () => {
    await connect();
    for (let i = 0; i < 2; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      await tick();
    }
    expect(sent().map(({ n }) => n)).toEqual([1, 2]);
  });

  it.each([false, true])("comes from the moment of the click, also before the connection (page replaces send: %s)", async (replaced) => {
    find("#more").click();
    if (replaced) {
      const send = client.send.bind(client);
      client.send = (message: any) => {
        send({ action: "extra", data: {} });
        send(message);
        send(message);
      };
    }
    await connect();
    expect(sent().map(({ action, n }) => [action, n])).toEqual(replaced ? [["extra", 2], ["more", 1], ["more", 3]] : [["more", 1]]);
  });

  it("ends an action with its reply, and not with its later results", async () => {
    await connect();
    for (const action of ["a", "b", "c", "d"]) client.send({ action, data: {} });
    expect(open(1, 2, 3, 4)).toEqual([true, true, true, true]);
    receive({ tree: { 0: "async" }, answers: 2 });
    receive({ tree: {}, meta: { success: false, errors: { _rate_limit: "slow" } } }); // a ping
    receive({ tree: { 0: "push" } });
    expect(open(1, 2, 3, 4)).toEqual([true, true, true, true]);
    const end = jest.spyOn(client, "actionEnded");
    receive({ tree: {}, meta: ok("a"), answers: 1 });
    expect(open(1, 2)).toEqual([false, true]);
    receive({ tree: {}, meta: { ...ok("c"), success: false }, answers: 3 });
    expect(open(1, 2, 3, 4)).toEqual([false, false, false, true]);
    expect(end.mock.calls).toEqual([
      [{ n: 1, result: "accepted", action: "a", over: "socket", data: {} }],
      [{ n: 2, result: "lost", action: "b", over: "socket", data: {} }],
      [{ n: 3, result: "refused", action: "c", over: "socket", data: {} }],
    ]);
  });

  it.each([
    ["the server closes the socket", () => mockSockets[0].close()],
    ["a tab connects again", () => client.performVisibilityReconnect()],
    ["the page disconnects", () => client.disconnect()],
  ])("loses the actions of the socket when %s", async (_, close) => {
    await connect();
    client.send({ action: "a", data: {} });
    void close();
    expect(open(1)).toEqual([false]);
  });

  it("keeps an action open while its reply waits for the full page", async () => {
    await connect();
    client.send({ action: "a", data: {} });
    receive({ tree: { 5: "no such slot" }, meta: ok("a"), answers: 1 });
    expect(open(1)).toEqual([true]);
    receive({ tree: { s: [PAGE, "</p>"], 0: "two" }, meta: ok("__full__") });
    expect(open(1)).toEqual([false]);
  });

  describe("over HTTP", () => {
    let answers: ((response: object | null) => Promise<void>)[];
    beforeEach(async () => {
      await connect();
      client.useHTTP = true;
      answers = [];
      (globalThis.fetch as jest.Mock).mockReset().mockImplementation(
        () =>
          new Promise((resolve, reject) =>
            answers.push(async (message) => {
              if (message) resolve({ ok: true, headers: new Map(), text: async () => JSON.stringify(message), ...message });
              else reject(new TypeError("Failed to fetch"));
              await tick();
            })
          )
      );
    });

    it("is not in the message, and the client counts the request", async () => {
      const [html, post] = [wrapper.innerHTML, globalThis.fetch as jest.Mock];
      find("#more").click();
      client.sendHTTPMultipart(find("form"), "save", new FormData());
      const { body } = (globalThis.fetch as jest.Mock).mock.calls[0][1];
      expect(JSON.parse(body)).toEqual({ action: "more", data: { value: "10", ok: "true" } });
      expect(open(1, 2)).toEqual([true, true]);
      await answers[1]({ tree: {}, meta: ok("save") });
      expect(open(1, 2)).toEqual([true, false]);
      await answers[0]({ tree: { 0: "late" }, meta: ok("more") });
      expect(open(1, 2)).toEqual([true, false]);
      expect(wrapper.innerHTML).toBe(html);
      expect(post.mock.calls[2][1].method).toBe("GET");
      await answers[2]({ tree: { s: [PAGE, "</p>"], 0: "two" } });
      expect(open(1, 2)).toEqual([false, false]);
      expect(find("p").textContent).toBe("two");
    });

    it.each([
      ["fails", null],
      ["is no page", { pong: true }],
      ["goes to another page", { redirected: true, url: "http://localhost/login" }],
    ])("ends when the request %s", async (_, answer) => {
      jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
      const end = jest.spyOn(client, "actionEnded");
      find("#more").click();
      await answers[0](answer);
      expect(end.mock.calls).toEqual([
        [{ n: 1, result: "lost", action: "more", over: "request", data: { value: "10", ok: "true" } }],
      ]);
    });

    it("forgets the requests when the page disconnects", async () => {
      find("#more").click();
      client.disconnect();
      expect(open(1)).toEqual([false]);
    });

    it("counts the end of an upload too", async () => {
      const uploads = [client.postUploadMultipart(new FormData()), client.postUploadCompleteHTTP({})];
      expect(open(1, 2)).toEqual([true, true]);
      await answers[0]({ tree: {}, meta: ok("upload_doc_complete") });
      const refused = expect(uploads[1]).rejects.toThrow("Failed to fetch");
      await answers[1](null);
      await uploads[0];
      await refused;
      expect(open(1, 2)).toEqual([false, false]);
    });
  });

  it("sends each text as a text, also from buttons and data attributes", async () => {
    await connect();
    const type = (value: string, event: string) => {
      find<HTMLInputElement>("#live").value = value;
      find("#live").dispatchEvent(new Event(event, { bubbles: true }));
    };
    for (const text of ["007", "1.50", "+4412", "12345678901234567890", "true", " 10 ", "1", ""]) {
      find<HTMLInputElement>("input[name=note]").value = text;
      find("form").dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: find("button[name=save]") })
      );
      expect(sent().pop().data).toEqual({
        note: text, big: "12345678901234567890", yes: "true", size: "1.50", on: true, value: "7", id: "42", // M5e decision 15
      });
      client.formLifecycleManager.reset(); // an open form, whose fields count
      for (const event of ["input", "change"]) {
        type(text, event);
        expect(sent().pop()).toMatchObject({ action: "live", data: { live: text, row: "3" } }); // M5e decision 15
      }
    }
  });
});
