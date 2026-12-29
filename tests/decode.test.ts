/**
 * Each kind of message of the server, over the WebSocket and as the answer to a
 * request. The transport must not change what the page sees.
 */
import { LiveTemplateClient } from "../livetemplate-client";
import { decode, WIRE } from "../state/decode";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

const FIRST = { tree: { s: ["<p>", "</p>"], 0: "one" }, meta: { success: true, errors: {} }, wire: WIRE };
const START = { upload_name: "photo", entries: [{ entry_id: "e1", client_name: "a.png", valid: true, auto_upload: false }] };

describe("decode", () => {
  it.each([
    ["text that is not JSON", "<html>"],
    ["null", "null"],
    ["an error without a code", '{"type":"error"}'],
    ["a message of a kind that it does not know", '{"type":"new"}'],
  ])("throws for %s", (_, text) => {
    expect(() => decode(text)).toThrow();
  });

  it("puts the static HTML of the table back in its places", () => {
    const m = decode('{"tree":{"S":[["<b>","</b>"]],"s":["",""],"0":{"s":0,"0":"a"}}}');
    expect(m).toMatchObject({ kind: "page", rule: { rule: "o5" }, update: { tree: { 0: { s: ["<b>", "</b>"], 0: "a" } } } });
  });
});

describe("the page sees the same", () => {
  let client: any;
  let wrapper: HTMLElement;
  let events: string[] = [];
  let warnings: string[];

  beforeEach(async () => {
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-lvt-id", "decode");
    document.body.replaceChildren(wrapper);
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    warnings = [];
    client.logger.warn = (m: string) => warnings.push(m);
    client.logger.error = (m: string, e: unknown) => warnings.push(`${m} ${e}`);
    const connecting = client.connect();
    await new Promise((done) => setTimeout(done));
    mockSockets[0].simulateOpen();
    await connecting;
  });

  afterEach(() => {
    client.disconnect();
    jest.restoreAllMocks();
  });

  function listen(): void {
    const log = (e: Event) => events.push(`${e.type} ${JSON.stringify((e as CustomEvent).detail)}`);
    for (const type of ["lvt:updated", "lvt:error"]) wrapper.addEventListener(type, log);
    const uploads = client.uploadHandler;
    jest.spyOn(uploads, "handleUploadStartResponse").mockImplementation(async (r) => void events.push(`start ${JSON.stringify(r)}`));
    jest.spyOn(uploads, "handleProgressMessage").mockImplementation((r) => void events.push(`progress ${JSON.stringify(r)}`));
  }

  const overSocket = (text: string) => mockSockets[0].onmessage!(new MessageEvent("message", { data: text }));
  const answers = (text: string) =>
    (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: true, headers: new Map(), text: async () => text });
  const overHTTP = async (text: string) => {
    answers(text);
    await client.sendHTTP({ action: "save" });
  };
  const asUploadAnswer = async (text: string) => {
    answers(text);
    await client.postUploadMultipart(new FormData()).catch(() => {});
  };

  it("an upload fails when the answer is no page", async () => {
    answers('{"type":"error","code":"full"}');
    await expect(client.postUploadMultipart(new FormData())).rejects.toThrow("refused");
  });

  it.each<[string, object, string[], string]>([
    ["a page", { tree: { 0: "two" }, meta: { success: true, errors: {}, action: "save" } }, ["lvt:updated"], "two"],
    ["a refusal", { tree: {}, meta: { success: false, errors: { _rate_limit: "Slow down." } } }, ["lvt:updated"], "one"],
    ["a refusal of an older core", { tree: null, meta: { success: false, errors: {} } }, ["lvt:updated"], "one"],
    ["an error", { type: "error", code: "topic_forbidden", topic: "a" }, ["lvt:error"], "one"],
    ["a pong", { pong: true }, [], "one"],
    ["the progress of an upload", { type: "upload_progress", upload_name: "photo", progress: 5 }, ["progress"], "one"],
    ["the start of an upload", START, ["start"], "one"],
    ["the end of an upload", { upload_name: "photo", success: true }, [], "one"],
    ["a cancelled upload", { type: "upload_cancelled", entry_id: "e1", success: true }, [], "one"],
    ["a cancelled upload of an older core", { entry_id: "e1", success: true }, [], "one"],
    ["an error without a code", { type: "error" }, [], "one"],
    ["a message of a new kind", { type: "new" }, [], "one"],
  ])("for %s", async (_, message, kinds, text) => {
    const seen: string[][] = [];
    listen();
    for (const send of [overSocket, overHTTP, asUploadAnswer]) {
      overSocket(JSON.stringify(FIRST));
      events = [];
      client.messageCount = 0;
      await send(JSON.stringify(message));
      seen.push([...events]);
      expect(wrapper.textContent).toBe(text);
    }
    expect(seen[0].map((e) => e.split(" ")[0])).toEqual(kinds);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("gives the start of an upload to the caller that asked over HTTP", async () => {
    answers(JSON.stringify(START));
    await expect(client.postUploadStartHTTP({})).resolves.toEqual(START);
    answers(JSON.stringify(FIRST));
    await expect(client.postUploadStartHTTP({})).rejects.toThrow("no answer to the start");
  });

  it("wires a new field of an answer over HTTP", async () => {
    client.attachActions(wrapper); // as connect() does
    overSocket(JSON.stringify({ ...FIRST, meta: { ...FIRST.meta, capabilities: ["change"] } }));
    await overHTTP('{"tree":{"0":{"s":["<input name=\\"q\\" value=\\"","\\">"],"0":"a"}}}');
    const send = jest.spyOn(client, "send").mockImplementation(() => {});
    const field = wrapper.querySelector<HTMLInputElement>("[name=q]")!;
    jest.useFakeTimers();
    field.value = "b";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    jest.advanceTimersByTime(300);
    jest.useRealTimers();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "change", data: { q: "b" } }));
  });

  describe("the number of the message format", () => {
    const page = (wire?: number) => JSON.stringify({ ...FIRST, wire });
    it.each<[string, (number | undefined)[], number]>([
      ["the same number", [WIRE, WIRE], 0],
      ["another number", [WIRE + 1, WIRE + 1], 1],
      ["no number", [undefined, undefined], 1],
    ])("%s", (_, wires, count) => {
      for (const wire of wires) overSocket(page(wire));
      overSocket('{"tree":{"0":"two"}}'); // a change has no number
      expect(warnings).toHaveLength(count);
      if (count) expect(warnings[0]).toContain(`reads format ${WIRE}`);
    });

    it("goes to the server with each ping", () => {
      client.heartbeatTick();
      client.stopHeartbeat();
      expect(mockSockets[0].sent.map((m) => JSON.parse(m))).toEqual([{ action: "__ping__", data: { wire: WIRE } }]);
    });
  });
});
