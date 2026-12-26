/** Uploads through the whole client: a submit, an update of the page, and the answer of the app. */

import { LiveTemplateClient } from "../livetemplate-client";
import { choose, chosen } from "./helpers/choose-file";
import { installFetchStub, installMockWebSocket, mockSockets } from "./helpers/mock-connect";

/** A row of the page, with the key of its record and the class of its file input. */
const row = (key: string, look = "") =>
  `<div data-key="${key}"><p data-key="photo"><input type="file" lvt-upload="doc" name="doc" class="${look}"></p></div>`;

let client: any;
let wrapper: HTMLElement;
let posted: FormData[];
let errors: string[];
let reply: object;

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const receive = (message: object) => client.receive(JSON.stringify(message));
const input = () => wrapper.querySelector<HTMLInputElement>("[type=file]")!;
const sent = () => mockSockets[0].sent.map((text) => JSON.parse(text));
const submit = () => wrapper.querySelector<HTMLButtonElement>("button")!.click();

async function open(form = "") {
  const statics = [
    `<form name="save"${form}><fieldset><input type="hidden" name="id" value="7" lvt-upload-with>`,
    `</fieldset><button name="save">Save</button></form>`,
  ];
  receive({ tree: { s: statics, 0: row("ann") }, meta: { success: true, errors: {} } });
  await settle();
}

function answer(more: object) {
  receive({ type: "upload_start", upload_name: "doc", entries: [{ entry_id: "1", client_name: "a.txt", valid: true, mode: "proxied", ...more }] });
  return settle();
}

beforeEach(async () => {
  installMockWebSocket();
  installFetchStub();
  history.replaceState(null, "", "/test");
  wrapper = document.createElement("div");
  wrapper.setAttribute("data-lvt-id", "uploads");
  document.body.replaceChildren(wrapper);
  client = new LiveTemplateClient({ logLevel: "silent" } as any);
  const connecting = client.connect();
  await settle();
  mockSockets[0].simulateOpen();
  await connecting;
  posted = [];
  errors = [];
  reply = { tree: {}, meta: { success: true, errors: {}, action: "upload_doc_complete" } };
  (globalThis.fetch as jest.Mock).mockImplementation(async (_, { body }) => {
    posted.push(body);
    return { ok: true, headers: new Map(), text: async () => JSON.stringify(reply) };
  });
  wrapper.addEventListener("lvt:upload:error", (e) => errors.push((e as CustomEvent).detail.error));
});

afterEach(() => {
  client.disconnect();
  jest.restoreAllMocks();
});

it("a submit sends the fields of a fieldset with its upload", async () => {
  await open();
  choose(input(), "a.txt");
  await answer({ auto_upload: false });
  submit();
  expect(wrapper.querySelector("fieldset")!.disabled).toBe(true);
  await settle();
  expect(posted.map((data) => data.get("id"))).toEqual(["7"]);
});

it.each([
  ["No to data-confirm", ` data-confirm="Sure?"`, () => jest.spyOn(window, "confirm").mockReturnValue(false)],
  ["a script that cancels it", "", () => wrapper.addEventListener("submit", (e) => e.preventDefault())],
])("a submit that does not go out starts no upload: %s", async (_, form, refuse) => {
  await open(form);
  choose(input(), "a.txt");
  await answer({ auto_upload: false });
  refuse();
  submit();
  await settle();
  expect([posted, chosen(input())]).toEqual([[], "a.txt"]);
  expect(sent().map(({ action }) => action)).toEqual(["upload_start"]);
});

it("a success empties the input, and its automatic upload goes on", async () => {
  await open();
  submit();
  choose(input(), "a.txt");
  receive({ tree: {}, meta: { success: true, errors: {}, action: "save" }, answers: 1 });
  input().value = ""; // in jsdom a reset leaves the files of the helper
  await answer({ auto_upload: true });
  expect(posted).toHaveLength(1);
});

describe.each([
  ["gives the input a different look", row("ann", "bad")],
  ["puts the input into a different row", row("bob")],
])("an update that %s", (_, tree) => {
  beforeEach(async () => {
    await open();
    choose(input(), "a.txt");
  });

  it("stops an automatic upload that has no answer yet", async () => {
    const before = input();
    receive({ tree: { 0: tree } });
    expect([input() === before, chosen(before)]).toEqual([true, ""]);
    await answer({ auto_upload: true });
    expect(posted).toEqual([]);
  });

  it("stops an upload that waits for the submit", async () => {
    await answer({ auto_upload: false });
    receive({ tree: { 0: tree } });
    expect(sent().map(({ action }) => action)).toEqual(["upload_start", "cancel_upload"]);
  });

  it("does not stop an upload that runs", async () => {
    let finish = () => {};
    (globalThis.fetch as jest.Mock).mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({ ok: true, headers: new Map(), text: async () => JSON.stringify(reply) })))
    );
    const complete = jest.fn();
    wrapper.addEventListener("lvt:upload:complete", complete);
    await answer({ auto_upload: true });
    receive({ tree: { 0: tree } });
    finish();
    await settle();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });
});

it.each<[string, object, string]>([
  ["the text of the field", { _general: "no", doc: "the storage is full" }, "the storage is full"],
  ["another text", { title: "no title" }, "no title"],
  ["a general text", {}, "The server refused the upload"],
])("an upload that the app refused fails with %s, and the page changes", async (_, texts, want) => {
  await open();
  reply = { tree: { 0: "refused" }, meta: { success: false, errors: texts, action: "upload_doc_complete" } };
  const end = jest.spyOn(client.actions, "end");
  const complete = jest.fn();
  wrapper.addEventListener("lvt:upload:complete", complete);
  choose(input(), "a.txt");
  await answer({ auto_upload: true });
  expect([errors, wrapper.querySelector("fieldset")!.textContent]).toEqual([[want], "refused"]);
  expect(complete).not.toHaveBeenCalled();
  expect(end.mock.calls.map(([, result]) => result)).toEqual(["refused"]);
});

it.each([
  ["at the input", `<input type="file" lvt-upload="doc" aria-invalid="`, `">`, "true"],
  ["in front of the input", "", `<input type="file" lvt-upload="doc">`, { s: ["<p>no</p>"] }],
])("a good file after a refused one goes with the submit, with the error %s", async (_, before, after, error) => {
  const statics = [`<form name="save">${before}`, `${after}<button name="save">Save</button></form>`];
  receive({ tree: { s: statics, 0: "" }, meta: { success: true, errors: {} } });
  await settle();
  choose(input(), "c.png");
  await answer({ client_name: "c.png", valid: false, error: "no" });
  receive({ tree: { 0: error }, uploads: true });
  await settle();
  choose(input(), "a.txt");
  await answer({ entry_id: "2", auto_upload: false });
  receive({ tree: { 0: "" }, uploads: true });
  await settle();
  expect(chosen(input())).toBe("a.txt");
  submit();
  await settle();
  expect(posted.map((data) => (data.get("doc") as File).name)).toEqual(["a.txt"]);
});

it.each([
  ["start", () => client.postUploadStartHTTP({ action: "upload_start", upload_name: "doc", files: [] })],
  ["bytes", () => client.postUploadMultipart(new FormData())],
  ["end", () => client.postUploadCompleteHTTP({})],
])("goes to the page to which the server sends the %s of an upload", async (_, post) => {
  const go = jest.spyOn(client, "performFullNavigation").mockImplementation(() => {});
  (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: true, redirected: true, url: "http://localhost/login", headers: new Map(), text: async () => "<h1>Log in</h1>" });
  await expect(post()).rejects.toThrow("different page");
  expect(go).toHaveBeenCalledWith("http://localhost/login");
});
