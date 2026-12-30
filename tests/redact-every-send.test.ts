import { LiveTemplateClient } from "../livetemplate-client";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

// Every way the client sends a message, each with a data-lvt-redact field on
// the page. The value typed into the field must reach no WebSocket frame, no
// fetch body (JSON or any FormData entry) and no lvt:pending detail.

const SECRET = "SECRET-111";
const SENTINEL = { redacted: true, field: "ssn" };

let pendingDetails: string[] = [];
const recordPending = (e: Event) => {
  pendingDetails.push(JSON.stringify((e as CustomEvent).detail));
};

function wire(html: string): HTMLDivElement {
  const w = document.createElement("div");
  w.setAttribute("data-lvt-id", "redact-every-send");
  w.innerHTML = html;
  document.body.appendChild(w);
  return w;
}

function fetchBodies(): string[] {
  const out: string[] = [];
  const f = (globalThis as any).fetch as jest.Mock;
  for (const call of f.mock.calls) {
    const body = call[1]?.body;
    if (body == null) continue;
    if (body instanceof FormData) {
      for (const [k, v] of body.entries()) {
        out.push(`${k}=${typeof v === "string" ? v : `file:${v.name}`}`);
      }
    } else {
      out.push(String(body));
    }
  }
  return out;
}

function frames(): string[] {
  return mockSockets.flatMap((s) => s.sent);
}

function everythingSent(): string[] {
  return [...frames(), ...fetchBodies(), ...pendingDetails];
}

function expectNoSecret(): void {
  const sent = everythingSent();
  expect(sent.length).toBeGreaterThan(0);
  for (const m of sent) {
    expect(m).not.toContain(SECRET);
  }
}

function frameFor(action: string): any {
  const raw = frames().find((f) => JSON.parse(f).action === action);
  expect(raw).toBeDefined();
  return JSON.parse(raw!);
}

function typeInto(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
}

describe("a data-lvt-redact value is never sent", () => {
  let client: LiveTemplateClient;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.replaceChildren();
    sessionStorage.clear();
    installMockWebSocket();
    installFetchStub();
    history.replaceState(null, "", "/test");
    pendingDetails = [];
    document.addEventListener("lvt:pending", recordPending, true);
  });

  afterEach(() => {
    document.removeEventListener("lvt:pending", recordPending, true);
    client?.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // Starts connect() and returns once the socket exists but is not open yet.
  async function startConnect(): Promise<{ done: Promise<void> }> {
    client = new LiveTemplateClient({ logLevel: "silent" } as any);
    const done = client.connect();
    await jest.advanceTimersByTimeAsync(0);
    return { done };
  }

  async function connect(): Promise<void> {
    const { done } = await startConnect();
    mockSockets[0].simulateOpen();
    await done;
  }

  it("form submit over WebSocket", async () => {
    const w = wire(`<form name="save"><input name="ssn" data-lvt-redact="ssn"><button>go</button></form>`);
    await connect();
    (w.querySelector("input") as HTMLInputElement).value = SECRET;

    submit(w.querySelector("form")!);
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("save").data.ssn).toEqual(SENTINEL);
    expect(pendingDetails).toHaveLength(1);
    expect(JSON.parse(pendingDetails[0]).data.ssn).toEqual(SENTINEL);
    expectNoSecret();
    expect(sessionStorage.getItem("lvt-redact:redact-every-send:ssn")).toBe(SECRET);
  });

  it("form submit over HTTP", async () => {
    const w = wire(`<form name="save"><input name="ssn" data-lvt-redact="ssn"><button>go</button></form>`);
    await connect();
    (client as any).useHTTP = true;
    (w.querySelector("input") as HTMLInputElement).value = SECRET;

    submit(w.querySelector("form")!);
    await jest.advanceTimersByTimeAsync(10);

    const body = fetchBodies().find((b) => b.includes('"save"'));
    expect(JSON.parse(body!).data.ssn).toEqual(SENTINEL);
    expect(pendingDetails).toHaveLength(1);
    expectNoSecret();
  });

  it("multipart upload of a form with a file", async () => {
    const w = wire(
      `<form name="save"><input type="file" name="doc"><input name="ssn" data-lvt-redact="ssn"><input data-lvt-redact="pin"><button>go</button></form>`
    );
    await connect();
    const file = new File(["bytes"], "scan.pdf");
    Object.defineProperty(w.querySelector('input[type="file"]'), "files", { value: [file] });
    (w.querySelector('input[name="ssn"]') as HTMLInputElement).value = SECRET;
    (w.querySelector('input[data-lvt-redact="pin"]') as HTMLInputElement).value = SECRET;

    submit(w.querySelector("form")!);
    await jest.advanceTimersByTimeAsync(10);

    const entries = fetchBodies();
    expect(entries).toContain("lvt-action=save");
    expect(entries).toContain(`ssn=${JSON.stringify(SENTINEL)}`);
    expect(entries).toContain(`pin=${JSON.stringify({ redacted: true, field: "pin" })}`);
    expect(pendingDetails).toHaveLength(1);
    expectNoSecret();
  });

  it("nameless input with lvt-on:input", async () => {
    const w = wire(`<input data-lvt-redact="ssn" lvt-on:input="typed">`);
    await connect();

    typeInto(w.querySelector("input")!, SECRET);
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("typed").data).toEqual({ ssn: SENTINEL });
    expectNoSecret();
  });

  it("lvt-on:input with lvt-mod:debounce", async () => {
    const w = wire(`<input name="ssn" data-lvt-redact="ssn" lvt-on:input="typed" lvt-mod:debounce="200">`);
    await connect();
    const input = w.querySelector("input")!;

    typeInto(input, "SECRET");
    typeInto(input, SECRET);
    await jest.advanceTimersByTimeAsync(500);

    expect(frameFor("typed").data).toEqual({ ssn: SENTINEL });
    expectNoSecret();
  });

  it("change auto-wiring", async () => {
    const w = wire(`<input name="ssn" data-lvt-redact="ssn" value=""><button lvt-on:click="ping">p</button>`);
    await connect();
    const wirer = (client as any).changeAutoWirer;
    wirer.setCapabilities(["change"]);
    wirer.analyzeStatics({ s: ['<input name="ssn" data-lvt-redact="ssn" value="', '">'], "0": "" });
    wirer.wireElements();

    typeInto(w.querySelector("input")!, SECRET);
    await jest.advanceTimersByTimeAsync(2000);
    w.querySelector("button")!.click();
    await jest.advanceTimersByTimeAsync(10);

    expect(frames().map((f) => JSON.parse(f).action)).not.toContain("change");
    expectNoSecret();
  });

  it("change auto-wiring of an unmarked field that shares the name of a marked one", async () => {
    const w = wire(
      `<form name="a"><input name="ssn" data-lvt-redact="ssn"></form><form name="b"><input id="plain" name="ssn" value=""></form>`
    );
    await connect();
    const wirer = (client as any).changeAutoWirer;
    wirer.setCapabilities(["change"]);
    wirer.analyzeStatics({ s: ['<input id="plain" name="ssn" value="', '">'], "0": "" });
    wirer.wireElements();

    typeInto(w.querySelector("#plain") as HTMLInputElement, "public-text");
    await jest.advanceTimersByTimeAsync(2000);

    expect(frames().map((f) => JSON.parse(f).action)).not.toContain("change");
  });

  it("field with an empty data-lvt-redact", async () => {
    const w = wire(`<input name="ssn" data-lvt-redact lvt-on:input="typed">`);
    await connect();

    typeInto(w.querySelector("input")!, SECRET);
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("typed").data).toEqual({ ssn: SENTINEL });
    expectNoSecret();
  });

  it("nameless field with an empty data-lvt-redact", async () => {
    const w = wire(`<input data-lvt-redact lvt-on:input="typed">`);
    await connect();

    typeInto(w.querySelector("input")!, SECRET);
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("typed").data).toEqual({ value: { redacted: true, field: "value" } });
    expectNoSecret();
  });

  it("a nameless field with an empty data-lvt-redact leaves another field's value alone", async () => {
    const w = wire(`<input data-lvt-redact><input id="q" lvt-on:input="search">`);
    await connect();

    typeInto(w.querySelector("#q") as HTMLInputElement, "public-text");
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("search").data).toEqual({ value: "public-text" });
  });

  it("control tied to its form with form=", async () => {
    const w = wire(
      `<form id="f" name="save"><button>go</button></form><input form="f" name="ssn" data-lvt-redact="ssn">`
    );
    await connect();
    (w.querySelector("input") as HTMLInputElement).value = SECRET;

    submit(w.querySelector("form")!);
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("save").data.ssn).toEqual(SENTINEL);
    expect(JSON.parse(pendingDetails[0]).data.ssn).toEqual(SENTINEL);
    expectNoSecret();
  });

  it("send queued before the socket opens", async () => {
    const w = wire(`<input name="ssn" data-lvt-redact="ssn" lvt-on:input="typed">`);
    const { done } = await startConnect();

    typeInto(w.querySelector("input")!, SECRET);
    client.send({ action: "early", data: { ssn: SECRET } });
    const queued = JSON.stringify((client as any).pendingSends);
    expect(queued).toContain('"typed"');
    expect(queued).not.toContain(SECRET);

    mockSockets[0].simulateOpen();
    await done;
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("typed").data.ssn).toEqual(SENTINEL);
    expect(frameFor("early").data.ssn).toEqual(SENTINEL);
    expectNoSecret();
  });

  it("field sent with a proxied upload by lvt-upload-with", async () => {
    const w = wire(
      `<form><input type="file" name="doc" lvt-upload="doc"><input name="ssn" data-lvt-redact="ssn" lvt-upload-with></form>`
    );
    await connect();
    (w.querySelector('input[name="ssn"]') as HTMLInputElement).value = SECRET;
    const uploads = (client as any).uploadHandler;
    const input = w.querySelector('input[type="file"]') as HTMLInputElement;

    await uploads.startUpload("doc", [new File(["bytes"], "scan.pdf")], input);
    await uploads.handleUploadStartResponse({
      upload_name: "doc",
      entries: [
        { entry_id: "e1", client_name: "scan.pdf", valid: true, auto_upload: true, mode: "proxied" },
      ],
    });
    await jest.advanceTimersByTimeAsync(10);

    const entries = fetchBodies();
    expect(entries).toContain("lvt-action=upload_doc_complete");
    expect(entries).toContain(`ssn=${JSON.stringify(SENTINEL)}`);
    expectNoSecret();
  });

  it("public client.send, without changing the caller's message", async () => {
    wire(`<input name="ssn" data-lvt-redact="ssn">`);
    await connect();
    const message = { action: "direct", data: { ssn: SECRET } };

    client.send(message);

    expect(frameFor("direct").data.ssn).toEqual(SENTINEL);
    expect(message.data.ssn).toBe(SECRET);
    expect(frames().join()).not.toContain(SECRET);
  });

  it("lvt-on:window:keydown handler", async () => {
    wire(
      `<input name="ssn" data-lvt-redact="ssn"><div lvt-on:window:keydown="shortcut" data-ssn="${SECRET}"></div>`
    );
    await connect();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("shortcut").data.ssn).toEqual(SENTINEL);
    expectNoSecret();
  });

  it("does not send the redact attribute as action data", async () => {
    const w = wire(`<input name="ssn" data-lvt-redact="ssn" lvt-on:change="edit">`);
    await connect();
    const input = w.querySelector("input")!;
    input.value = SECRET;

    input.dispatchEvent(new Event("change", { bubbles: true }));
    await jest.advanceTimersByTimeAsync(10);

    expect(frameFor("edit").data).toEqual({ ssn: SENTINEL });
    expectNoSecret();
  });
});
