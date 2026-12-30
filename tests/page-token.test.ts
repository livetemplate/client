/**
 * The name and the id of the page: which requests have them, and how an action with a
 * file ends when its answer comes over the socket.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { fetchInitialState } from "../transport/websocket";
import { PageToken, withBackMark, withoutToken } from "../transport/page-token";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const NAME = "abcdefgh0123456789_-ABCDEFGHIJ";
const OTHER = "abcdefghJIHGFEDCBA-_9876543210";
const ID = `${NAME}.0123456789abcdefghijkl`;
const FORM = `<form name="save"><fieldset><input name="note"><input type="file" name="doc"><button>Save</button></fieldset></form><p>`;

const tick = () => new Promise((done) => setTimeout(done, 2));
const html = (id: string, name?: string) =>
  `<html><body><div data-lvt-id="${id}"${name ? ` data-lvt-page="${name}"` : ""}><p>new</p></div></body></html>`;

describe("PageToken", () => {
  const token = (text: string | null) => {
    const t = new PageToken();
    t.newPage(text);
    return t;
  };

  it("changes no other part of an address", () => {
    expect(token(ID).addTo("/a")).toBe(`/a?lvt-page=${ID}`);
    expect(token(ID).addTo("/a?q=a%2Fb&q=c&x=1+2#top")).toBe(`/a?q=a%2Fb&q=c&x=1+2&lvt-page=${ID}#top`);
    expect(token(null).addTo("/a?q=a%2Fb#top")).toBe("/a?q=a%2Fb#top");
    // A link that somebody copied can have the token of a different page.
    expect(token(ID).addTo(`/a?lvt-page=${OTHER}&q=1#top`)).toBe(`/a?q=1&lvt-page=${ID}#top`);
  });

  it("goes out of an address again", () => {
    for (const address of ["/a", "/a?q=a%2Fb&q=c", "/a#top", "/a?q=1#top", "http://x.example/a?lvt-pages=1"]) {
      expect(withoutToken(token(ID).addTo(address))).toBe(address);
      expect(withoutToken(address)).toBe(address);
    }
    expect(withoutToken(`/a?lvt-page=${ID}&q=1`)).toBe("/a?q=1");
  });

  it("gets the mark of a page that comes back only behind an id", () => {
    expect(withBackMark(`/a?lvt-page=${ID}`)).toBe(`/a?lvt-page=${ID}~back`);
    expect(withBackMark(`/a?q=1.2&lvt-page=${ID}&x=1#a.b`)).toBe(`/a?q=1.2&lvt-page=${ID}~back&x=1#a.b`);
    for (const address of ["/a?q=1.2", `/a?lvt-page=${NAME}`, `/a?lvt-page=${NAME}~full&q=1.2`, `/a?lvt-page=${ID}~back`]) {
      expect(withBackMark(address)).toBe(address);
    }
    expect(withoutToken(withBackMark(`/a?lvt-page=${ID}`))).toBe("/a");
  });

  it("goes in the headers only to the origin of the page", () => {
    expect(token(ID).headers("/a", 3)).toEqual({ "X-Lvt-Page": ID, "X-Lvt-N": "3" });
    expect(token(ID).headers(`${location.origin}/a`)).toEqual({ "X-Lvt-Page": ID });
    expect(token(ID).headers("https://api.example/a", 3)).toEqual({});
    expect(token(null).headers("/a", 3)).toEqual({});
    expect(token(ID).dialogHeader("/a")).toEqual({ "X-Lvt-Dialog": "1" });
    expect(token(ID).dialogHeader("https://api.example/a")).toEqual({});
    expect(token(null).dialogHeader("/a")).toEqual({}); // core v0.39.12
  });
});

describe("the page of a client", () => {
  let client: any;
  let wrapper: HTMLElement;
  let requests: { url: string; method: string; headers: Record<string, string> }[];
  /** The next answers to a POST. */
  let answers: ((value: unknown) => void)[];
  let hasWebSocket: string;
  let initial: object;
  let events: string[];

  const socket = () => mockSockets[mockSockets.length - 1];
  const receive = (message: object) => socket().onmessage!(new MessageEvent("message", { data: JSON.stringify(message) }));
  const form = () => wrapper.querySelector("form")!;
  const waits = () => form().getAttribute("aria-busy") === "true";
  const posts = () => requests.filter((r) => r.method === "POST");
  const submit = () => {
    form().querySelector("input")!.value = "typed";
    const fieldset = form().querySelector("fieldset")!;
    const submission = client.formLifecycleManager.setActiveSubmission(form(), null, null);
    expect(fieldset.disabled).toBe(true);
    const data = new FormData();
    data.append("doc", new File(["x"], "x.txt"));
    client.sendHTTPMultipart(form(), "save", data, submission);
  };
  const connect = async (name?: string) => {
    if (name) wrapper.setAttribute("data-lvt-page", name);
    const connecting = client.connect();
    await tick();
    if (hasWebSocket === "enabled") {
      socket().simulateOpen();
      receive(initial);
    }
    await connecting;
  };
  const noContent = async (worked = false) => {
    answers.shift()!({ ok: true, status: 204, headers: new Map(worked ? [["X-Lvt-Done", "1"]] : []), text: async () => "" });
    await tick();
  };

  beforeEach(() => {
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/a?q=a%2Fb");
    document.body.innerHTML = `<div data-lvt-id="page">${FORM}</p></div>`;
    wrapper = document.querySelector("div")!;
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    requests = [];
    answers = [];
    events = [];
    jest.spyOn(window, "scrollTo").mockImplementation(() => {});
    hasWebSocket = "enabled";
    initial = { tree: { s: [FORM, "</p>"], 0: "one" }, meta: { success: true, errors: {} }, wire: 4, page: ID };
    (globalThis.fetch as jest.Mock).mockImplementation((url: string, { method, headers }: any) => {
      requests.push({ url, method, headers });
      if (method === "HEAD") return Promise.resolve({ headers: new Map([["X-LiveTemplate-WebSocket", hasWebSocket]]) });
      if (method === "GET") return Promise.resolve({ ok: true, headers: new Map(), text: async () => JSON.stringify(initial) });
      return new Promise((resolve) => answers.push(resolve));
    });
    for (const type of ["lvt:success", "lvt:error", "lvt:upload:error"]) {
      wrapper.addEventListener(type, (e: any) => events.push(`${type} ${e.detail?.error ?? ""}`.trim()), true);
    }
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  it("is the name first, and the id from the first message on", async () => {
    await connect(NAME);
    expect(socket().url).toBe(`ws://localhost/a?q=a%2Fb&lvt-page=${NAME}`);
    expect(requests[0].url).toBe("/a?q=a%2Fb"); // the look if there is a WebSocket
    const again = client.performVisibilityReconnect();
    await tick();
    socket().simulateOpen();
    await again;
    expect(socket().url).toBe(`ws://localhost/a?q=a%2Fb&lvt-page=${ID}`);
  });

  it("stays when the client connects again to the same page", async () => {
    await connect(NAME);
    client.disconnect();
    await connect();
    expect(socket().url).toContain(`lvt-page=${ID}`);
  });

  it("goes to a WebSocket at a fixed address, also when the transport connects again", async () => {
    client = new LiveTemplateClient({ logLevel: "silent", wsUrl: "wss://x.example/ws?k=1", autoReconnect: true, reconnectDelay: 1 } as any);
    jest.spyOn(Math, "random").mockReturnValue(0);
    await connect(NAME);
    expect(socket().url).toBe(`wss://x.example/ws?k=1&lvt-page=${NAME}`);
    socket().close();
    await new Promise((done) => setTimeout(done, 20));
    expect(mockSockets).toHaveLength(2);
    expect(socket().url).toBe(`wss://x.example/ws?k=1&lvt-page=${ID}`);
  });

  // Middleware can check a signature over the whole query, and refuse what it did not sign.
  describe("if the server refuses an address with it", () => {
    const refuse = () => {
      socket().onerror!(new Event("error"));
      socket().close();
    };
    const urls = () => mockSockets.map(({ url }) => url);
    const SIGNED = "wss://x.example/ws?sig=1";
    let onError: jest.Mock;

    beforeEach(() => {
      onError = jest.fn();
      client = new LiveTemplateClient({ logLevel: "silent", wsUrl: SIGNED, autoReconnect: true, reconnectDelay: 1, onError } as any);
      jest.spyOn(Math, "random").mockReturnValue(0);
    });

    it("is left out, and the page works as with an older client", async () => {
      delete (initial as any).page;
      wrapper.setAttribute("data-lvt-page", NAME);
      const connecting = client.connect();
      await tick();
      refuse();
      socket().simulateOpen();
      receive(initial);
      await connecting;
      expect(urls()).toEqual([`${SIGNED}&lvt-page=${NAME}`, SIGNED]);
      expect(onError).not.toHaveBeenCalled();
      expect(requests.map(({ method }) => method)).toEqual(["HEAD"]);
      expect(wrapper.textContent).toContain("one");

      // The same after a break.
      socket().close();
      await new Promise((done) => setTimeout(done, 20));
      refuse();
      expect(urls().slice(2)).toEqual([`${SIGNED}&lvt-page=${NAME}`, SIGNED]);
    });

    it("stays if core already knows the page, because the server is then only gone", async () => {
      await connect(NAME);
      socket().close();
      await new Promise((done) => setTimeout(done, 20));
      refuse();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(urls()).toEqual([`${SIGNED}&lvt-page=${NAME}`, `${SIGNED}&lvt-page=${ID}`]);
    });

    it("tries each address one time, and then uses HTTP", async () => {
      wrapper.setAttribute("data-lvt-page", NAME);
      const connecting = client.connect();
      await tick();
      refuse();
      refuse();
      await connecting;
      expect(urls()).toHaveLength(2);
      expect(client.useHTTP).toBe(true);
    });

    it("is left out over HTTP too", async () => {
      hasWebSocket = "disabled";
      const fetchPage = (globalThis.fetch as jest.Mock).getMockImplementation()!;
      (globalThis.fetch as jest.Mock).mockImplementation((url: string, init: any) => {
        const answer = fetchPage(url, init);
        return init.method === "GET" && url.includes("lvt-page") ? Promise.resolve({ ok: false, status: 403 }) : answer;
      });
      await connect(NAME);
      expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
        "HEAD /a?q=a%2Fb", `GET /a?q=a%2Fb&lvt-page=${NAME}`, "GET /a?q=a%2Fb",
      ]);
      expect(wrapper.textContent).toContain("one");
    });

    it("gets no second request over HTTP after a fault of the network", async () => {
      hasWebSocket = "disabled";
      const fetchPage = (globalThis.fetch as jest.Mock).getMockImplementation()!;
      (globalThis.fetch as jest.Mock).mockImplementation((url: string, init: any) => {
        const answer = fetchPage(url, init);
        return init.method === "GET" ? Promise.reject(new TypeError("Failed to fetch")) : answer;
      });
      await connect(NAME);
      expect(requests.map(({ method }) => method)).toEqual(["HEAD", "GET"]);
    });
  });

  it("is in the requests of a client without a WebSocket", async () => {
    hasWebSocket = "disabled";
    await connect(NAME);
    expect(requests[1]).toMatchObject({ method: "GET", url: `/a?q=a%2Fb&lvt-page=${NAME}` });
    client.send({ action: "save", data: {} });
    submit();
    for (const { url, headers } of posts()) {
      expect(url).toBe("/a?q=a%2Fb");
      expect(headers).toMatchObject({ "X-Lvt-Page": ID });
      expect(headers).not.toHaveProperty("X-Lvt-N");
    }
    expect(posts()).toHaveLength(2);
  });

  it("is in no request if core gave none", async () => {
    delete (initial as any).page;
    await connect();
    submit();
    expect(socket().url).toBe("ws://localhost/a?q=a%2Fb");
    expect(Object.keys(posts()[0].headers)).toEqual(["Accept"]);
  });

  it("has no header in a request to a different origin", async () => {
    client = new LiveTemplateClient({ logLevel: "silent", liveUrl: "https://api.example/live", wsUrl: "wss://api.example/live" } as any);
    await connect(NAME);
    submit();
    expect(posts()[0].url).toBe("https://api.example/live");
    expect(Object.keys(posts()[0].headers)).toEqual(["Accept"]);
  });

  describe("after a link", () => {
    const follow = (page: string) => {
      history.pushState(null, "", "/b");
      client.handleNavigationResponse(page, "http://localhost/b");
    };

    it("is the new one, without an id", async () => {
      await connect(NAME);
      follow(html("page", OTHER));
      await tick();
      expect(socket().url).toBe(`ws://localhost/b?lvt-page=${OTHER}`);
      expect(wrapper.getAttribute("data-lvt-page")).toBe(OTHER);
      follow(html("page", OTHER));
      await tick();
      expect(socket().url).toBe(`ws://localhost/b?lvt-page=${OTHER}`);
    });

    it("has no id also if the new page has the same name", async () => {
      await connect(NAME);
      follow(html("page", NAME));
      await tick();
      expect(socket().url).toBe(`ws://localhost/b?lvt-page=${NAME}`);
    });

    it("is forgotten if the new page has none", async () => {
      await connect(NAME);
      follow(html("page"));
      await tick();
      expect(socket().url).toBe("ws://localhost/b");
      expect(wrapper.hasAttribute("data-lvt-page")).toBe(false);
      follow("<html><body><p>static</p></body></html>");
      expect(client.pageToken.addTo("/x")).toBe("/x");
    });

    it("is the new one also without a WebSocket", async () => {
      hasWebSocket = "disabled";
      await connect(NAME);
      delete (initial as any).page;
      follow(html("page", OTHER));
      await tick();
      expect(requests.pop()!.url).toBe(`/b?lvt-page=${OTHER}`);
      client.send({ action: "save", data: {} });
      expect(posts()[0].headers).toMatchObject({ "X-Lvt-Page": OTHER });
    });
  });

  it("goes back with the mark that core wrote after the name", () => {
    const token = new PageToken();
    token.connectTo(`${NAME}~full`);
    expect(token.addressesOf("/a")).toEqual([`/a?lvt-page=${NAME}~full`, "/a"]);
    token.opened(ID);
    token.connectTo(`${NAME}~full`);
    expect(token.addTo("/a")).toBe(`/a?lvt-page=${ID}`);
  });

  it("is not in the address bar after a redirect of the first tree", async () => {
    const token = new PageToken();
    token.newPage(ID);
    const moved = jest.fn();
    const answer = (url: string) =>
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true, redirected: true, url, headers: new Map(), text: async () => JSON.stringify(initial),
      });
    answer(`http://localhost/a/?q=1&lvt-page=${ID}`);
    expect(await fetchInitialState("/a?q=1", undefined, token, moved)).toBeNull();
    expect(moved).toHaveBeenCalledWith("http://localhost/a/?q=1");
    // The same page, for example after a redirect from http to https in front of the app.
    moved.mockClear();
    answer(`http://localhost/a?q=1&lvt-page=${ID}`);
    expect(await fetchInitialState("/a?q=1", undefined, token, moved)).toMatchObject({ kind: "page" });
    expect(moved).not.toHaveBeenCalled();
  });

  describe("an action with a file beside the socket", () => {
    const saved = (success = true) => ({
      tree: { 0: "two" }, answers: 1, meta: { success, errors: success ? {} : { doc: "no" }, action: "save" },
    });

    beforeEach(() => connect(NAME));

    it("says its number and the page", () => {
      submit();
      expect(posts()[0].headers).toEqual({ Accept: "application/json", "X-Lvt-Page": ID, "X-Lvt-N": "1" });
    });

    it("says if its button only closes a dialog, and the console names one without a method", async () => {
      const warn = jest.spyOn(client.logger, "warn");
      wrapper.querySelector("p")!.insertAdjacentHTML("afterend", `<dialog><form method="dialog"><input type="file" name="doc"><button name="cancel"></button></form></dialog>`);
      const dialog = wrapper.querySelector("dialog")!;
      Object.assign(dialog, { open: true, close: () => (dialog.open = false) }); // jsdom has no close
      Object.defineProperty(dialog.querySelector("input")!, "files", { value: [new File(["x"], "x.txt")] });
      dialog.querySelector("button")!.click();
      expect(posts()[0].headers).toMatchObject({ "X-Lvt-Dialog": "1", "X-Lvt-N": "1" });

      const reply = { tree: {}, answers: 1, meta: { success: true, errors: {}, action: "cancel" } };
      receive({ ...reply, meta: { ...reply.meta, noMethod: true } });
      expect(dialog.open).toBe(false);
      expect(events).toEqual(["lvt:success"]);
      expect(warn.mock.calls).toEqual([[expect.stringContaining('"cancel"')]]);

      client.send({ action: "cancel", data: {} });
      receive({ ...reply, answers: 2 });
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("ends with the update that comes before the 204", async () => {
      submit();
      receive(saved());
      expect(waits()).toBe(false);
      await noContent();
      expect(events).toEqual(["lvt:success"]);
      expect(wrapper.querySelector("p")!.textContent).toBe("two");
    });

    it("waits after the 204 for the update", async () => {
      submit();
      await noContent();
      expect(waits()).toBe(true);
      receive(saved());
      expect(waits()).toBe(false);
      expect(events).toEqual(["lvt:success"]);
    });

    it("does not end with the reply to a click that started later", async () => {
      submit();
      client.send({ action: "more", data: {} });
      const click = { tree: {}, answers: 2, meta: { success: true, errors: {}, action: "more" } };
      await noContent(); // it overtakes both messages of the socket
      receive(click);
      expect(waits()).toBe(true);
      client.send({ action: "more", data: {} });
      receive({ ...click, answers: 3 });
      expect(waits()).toBe(true);
      receive(saved());
      expect(waits()).toBe(false);
      expect(events).toEqual(["lvt:success"]);
    });

    it("has the errors of a refused file in the update", async () => {
      submit();
      await noContent();
      receive(saved(false));
      expect(waits()).toBe(false);
      expect(events).toEqual(["lvt:error"]);
      expect(form().querySelector("input")!.value).toBe("typed");
    });

    it("opens the form if the socket closes between the 204 and the update", async () => {
      submit();
      await noContent();
      socket().close();
      expect(waits()).toBe(false);
      expect(events).toEqual([]);
      expect(form().querySelector("input")!.value).toBe("typed");
    });

    it.each([["and stays closed", false], ["and a new one is open", true]])(
      "opens the form if the socket closes before the 204 %s", async (_, isNew) => {
        submit();
        socket().close();
        expect(waits()).toBe(true); // the request can still get an answer
        if (isNew) {
          const again = client.performVisibilityReconnect();
          await tick();
          socket().simulateOpen();
          await again;
        }
        await noContent();
        expect(waits()).toBe(false);
        expect(form().querySelector("input")!.value).toBe("typed");
      });

    it.each([["before", true], ["after", false]])("succeeds if the action worked and the socket closes %s the 204", async (_, first) => {
      submit();
      if (first) socket().close();
      await noContent(true);
      if (!first) {
        expect(waits()).toBe(true);
        socket().close();
      }
      expect(waits()).toBe(false);
      expect(events).toEqual(["lvt:success"]);
      expect(form().querySelector("input")!.value).toBe("");
    });

    describe("on a socket that brings nothing any more", () => {
      const pings = () => socket().sent.filter((text: string) => text.includes("__ping__")).length;
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());
      const over = async () => {
        submit();
        answers.shift()!({ ok: true, status: 204, headers: new Map([["X-Lvt-Done", "1"]]), text: async () => "" });
        await jest.advanceTimersByTimeAsync(2);
      };

      it("ends the form and connects again", async () => {
        await over();
        expect(pings()).toBe(1);
        await jest.advanceTimersByTimeAsync(9900); // the time of a heartbeat
        expect(waits()).toBe(true);
        await jest.advanceTimersByTimeAsync(200);
        expect(waits()).toBe(false);
        expect(events).toEqual(["lvt:success"]);
        expect(mockSockets).toHaveLength(2);
      });

      it("waits for a late update if the socket lives", async () => {
        await over();
        receive({ pong: true });
        await jest.advanceTimersByTimeAsync(60_000);
        expect(waits()).toBe(true);
        receive(saved());
        expect(waits()).toBe(false);
        expect(mockSockets).toHaveLength(1);
      });

      it("sends no ping if the update is there", async () => {
        submit();
        receive(saved());
        answers.shift()!({ ok: true, status: 204, headers: new Map(), text: async () => "" });
        await jest.advanceTimersByTimeAsync(2);
        expect(pings()).toBe(0);
      });
    });

    describe("with the update in the answer", () => {
      const PLACE = 5000;
      const text = () => wrapper.querySelector("p")!.textContent;
      const mark = (changes: string[] | undefined = ["0"]) => receive({ answers: 1, meta: saved().meta, changes });
      const pushes = (value: string) => receive({ tree: { 0: value } });
      const reply = async (place: number, message: object, headers: [string, string][] = []) => {
        answers.shift()!({ ok: true, status: 200, headers: new Map([["X-Lvt-Place", String(place)], ...headers]), text: async () => JSON.stringify(message) });
        await jest.advanceTimersByTimeAsync(2);
      };
      const asks = () => socket().sent.filter((m: string) => m.includes("__full__")).length;
      const full = { ...saved(), tree: { s: [FORM, "</p>"], 0: "full" } };

      beforeEach(async () => {
        client.disconnect();
        client = new LiveTemplateClient({ logLevel: "silent" } as any);
        initial = { ...initial, place: PLACE };
        await connect(NAME);
        requests = [];
        jest.useFakeTimers();
        submit();
      });
      afterEach(() => jest.useRealTimers());

      it("shows it at its place, whichever connection is first", async () => {
        mark();
        pushes("three"); // the server made it after the answer
        expect([text(), waits()]).toEqual(["one", true]);
        await reply(PLACE + 1, saved());
        expect([text(), waits(), events]).toEqual(["three", false, ["lvt:success"]]);
      });

      it("does not hold an update for another part of the page", async () => {
        mark(["7"]);
        pushes("three");
        expect(text()).toBe("three");
      });

      it("asks for the full page if the request brings no byte for two seconds", async () => {
        mark();
        await jest.advanceTimersByTimeAsync(1900);
        expect(asks()).toBe(0);
        await jest.advanceTimersByTimeAsync(200);
        expect(asks()).toBe(1);
        receive({ ...full, answers: undefined, meta: { success: true, errors: {}, action: "__full__" } });
        expect([text(), waits(), events]).toEqual(["full", false, ["lvt:success"]]);
      });

      it("asks with a request if the socket is dead", async () => {
        await reply(PLACE + 2, saved(false)); // the message before it is lost
        expect(waits()).toBe(true);
        await jest.advanceTimersByTimeAsync(1000);
        expect(posts()).toHaveLength(2);
        await reply(PLACE + 3, { ...full, answers: 2, meta: { success: true, errors: {}, action: "__full__" } });
        expect([text(), waits(), events]).toEqual(["full", false, ["lvt:error"]]);
      });

      it("asks the server if the request breaks, and waits for the socket if the action is there", async () => {
        answers.shift()!(Promise.reject(new TypeError("cut")));
        await jest.advanceTimersByTimeAsync(2);
        expect(socket().sent.pop()).toMatch(/"__ping__".*"n":1|"n":1.*"__ping__"/);
        receive({ pong: true, n: 1, has: true });
        await jest.advanceTimersByTimeAsync(2);
        expect(waits()).toBe(true);
        receive(saved());
        expect([text(), waits(), events]).toEqual(["two", false, ["lvt:success"]]);
      });

      it("opens the form if the request breaks and the server does not have the action", async () => {
        answers.shift()!(Promise.reject(new TypeError("cut")));
        await jest.advanceTimersByTimeAsync(2);
        receive({ pong: true, n: 1, has: false });
        await jest.advanceTimersByTimeAsync(2);
        expect([waits(), events]).toEqual([false, ["lvt:error"]]);
      });

      it("changes the address if the action went to a query of its own page", async () => {
        mark();
        await reply(PLACE + 1, full, [["X-Lvt-Address", "/a?tab=2"]]);
        expect([text(), location.search]).toEqual(["full", "?tab=2"]);
      });

      const newSocket = async (value?: string) => {
        socket().close();
        const again = client.performVisibilityReconnect();
        await jest.advanceTimersByTimeAsync(2);
        socket().simulateOpen();
        if (value) receive({ ...initial, tree: { s: [FORM, "</p>"], 0: value }, place: 90_000 });
        await again;
      };

      it.each([["", { "X-Lvt-Place": String(PLACE + 1) }], [" that found no socket", {}]])(
        "leaves the page of a new socket, which brings the change, for an answer%s", async (_, headers) => {
          await newSocket("new");
          answers.shift()!({ ok: true, status: 200, headers: new Map(Object.entries(headers)), text: async () => JSON.stringify(full) });
          await jest.advanceTimersByTimeAsync(2);
          expect([text(), waits(), events]).toEqual(["new", false, ["lvt:success"]]);
          pushes("new and saved");
          expect(text()).toBe("new and saved");
        });

      it("shows the answer to a click without a socket, because core tells no socket of it", async () => {
        socket().close();
        client.send({ action: "save", data: {} });
        expect(posts().pop()!.headers).not.toHaveProperty("X-Lvt-N");
        await newSocket("new");
        answers.pop()!({ ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(full) });
        await jest.advanceTimersByTimeAsync(2);
        expect(text()).toBe("full");
      });

      it("shows the answer while no socket is open", async () => {
        socket().close();
        await reply(PLACE + 1, full);
        expect([text(), waits(), events]).toEqual(["full", false, ["lvt:success"]]);
      });
    });

    it("takes the page in the answer from an older core", async () => {
      submit();
      answers.shift()!({ ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ ...saved(), answers: undefined }) });
      await tick();
      expect(waits()).toBe(false);
      expect(events).toEqual(["lvt:success"]);
    });
  });

  describe("an upload beside the socket", () => {
    const done = (success: boolean) => ({
      tree: { 0: "two" }, answers: 1, meta: { success, errors: success ? {} : { doc: "too large" }, action: "upload_doc_complete" },
    });
    const start = () => {
      const result = client.postUploadMultipart(new FormData()).then(() => "done", (e: Error) => e.message);
      return result as Promise<string>;
    };

    beforeEach(() => connect(NAME));

    it.each([[true, "done"], [false, "too large"]])("ends with its update, success %s", async (success, want) => {
      for (const updateFirst of [true, false]) {
        const n = client.actions.newest + 1;
        const upload = start();
        expect(posts().pop()!.headers).toMatchObject({ "X-Lvt-Upload": "proxied", "X-Lvt-N": String(n) });
        if (updateFirst) receive({ ...done(success), answers: n });
        await noContent();
        if (!updateFirst) receive({ ...done(success), answers: n });
        expect(await upload).toBe(want);
      }
      expect(client.uploadEnds.size).toBe(0);
    });

    it("fails if the socket closes before its update", async () => {
      const upload = start();
      await noContent();
      socket().close();
      expect(await upload).toMatch("connection closed");
    });

    it("is done if the socket closes and the action worked", async () => {
      const upload = start();
      await noContent(true);
      socket().close();
      expect(await upload).toBe("done");
    });

    it("does nothing after the page went away", async () => {
      const upload = start();
      await noContent();
      client.disconnect();
      expect(await upload).toBe("done");
    });
  });
});
