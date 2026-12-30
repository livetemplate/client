/** Each upload sends the file that its input shows, and an answer changes only its own files. */

import { UploadHandler } from "../upload/upload-handler";
import type { UploadHandlerOptions } from "../upload/types";
import { choose, chosen } from "./helpers/choose-file";

const pass = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The files that an upload over the WebSocket reads now. */
let reading = 0;
const { readAsDataURL } = FileReader.prototype;
beforeAll(() => {
  FileReader.prototype.readAsDataURL = function (file) {
    reading++;
    this.addEventListener("loadend", () => reading--);
    readAsDataURL.call(this, file);
  };
});
afterAll(() => void (FileReader.prototype.readAsDataURL = readAsDataURL));

/** The time for an upload. On a busy computer, the reading of a file can take longer. */
const settle = async () => {
  await pass(100);
  while (reading) await pass(10);
};

const named = (name: string, text: string) => new File([text], name);

function entry(id: string, name: string, more: object = {}) {
  return { entry_id: id, client_name: name, valid: true, auto_upload: true, mode: "volume", ...more };
}
const refused = { valid: false, error: "refused" };
const onSubmit = { auto_upload: false };

function open(html: string, options: UploadHandlerOptions = {}) {
  document.body.innerHTML = html;
  const sent: any[] = [];
  const errors: string[] = [];
  const handler = new UploadHandler((message) => sent.push(message), {
    onError: ({ file }, message) => errors.push(`${file.name}: ${message}`),
    ...options,
  });
  handler.initializeFileInputs(document.body);
  return {
    handler,
    errors,
    inputs: Array.from(document.querySelectorAll<HTMLInputElement>("[type=file]")),
    answer: async (...entries: object[]) => {
      await handler.handleUploadStartResponse({ upload_name: "doc", entries } as any);
      await settle();
    },
    submit: async (input?: HTMLInputElement) => {
      handler.triggerPendingUploads("doc", input);
      await settle();
    },
    /** The texts that arrived at the server, by the id of their entry. */
    arrived: () => {
      const texts: Record<string, string> = {};
      for (const { action, entry_id, chunk_base64 } of sent) {
        if (action === "upload_chunk") texts[entry_id] = (texts[entry_id] ?? "") + atob(chunk_base64);
      }
      return texts;
    },
    /** The names in each upload_start. */
    starts: () => sent.filter(({ action }) => action === "upload_start").map(({ files }) => files.map((file: any) => file.name)),
    cancelled: () => sent.filter((message) => message.action === "cancel_upload").map((message) => message.entry_id),
  };
}

const one = `<input type="file" lvt-upload="doc">`;
const many = `<input type="file" lvt-upload="doc" multiple>`;

describe("answers to upload_start", () => {
  it("belong to the choices in their order", async () => {
    const { inputs, answer, arrived, errors } = open(one + one);
    choose(inputs[0], "a.txt");
    choose(inputs[1], "b.txt");
    await answer(entry("1", "a.txt"));
    expect(inputs.map(chosen)).toEqual(["", "b.txt"]);
    await answer(entry("2", "b.txt"));
    expect(arrived()).toEqual({ 1: "a.txt", 2: "b.txt" });
    expect(errors).toEqual([]);
  });

  it("cancel a file that the user replaced", async () => {
    const { inputs, answer, arrived, cancelled, errors } = open(one);
    choose(inputs[0], "a.txt");
    choose(inputs[0], "b.txt");
    await answer(entry("1", "a.txt"));
    expect(chosen(inputs[0])).toBe("b.txt");
    await answer(entry("2", "b.txt"));
    expect([arrived(), cancelled(), errors]).toEqual([{ 2: "b.txt" }, ["1"], []]);
  });

  it("leave the new choice when the server refuses the one before", async () => {
    const { inputs, answer, errors } = open(one);
    choose(inputs[0], "big.txt");
    choose(inputs[0], "ok.txt");
    await answer(entry("1", "big.txt", refused));
    expect([chosen(inputs[0]), errors]).toEqual(["ok.txt", ["big.txt: refused"]]);
  });

  it("tell two files with one name apart", async () => {
    const { inputs, answer, submit, arrived } = open(many);
    choose(inputs[0], named("x.txt", "one"), named("x.txt", "two"));
    await answer(entry("1", "x.txt", onSubmit), entry("2", "x.txt", onSubmit));
    expect(chosen(inputs[0])).toBe("x.txt,x.txt");
    await submit();
    expect(arrived()).toEqual({ 1: "one", 2: "two" });
  });

  it("take only the refused one of two files with one name out", async () => {
    const { inputs, answer, submit, arrived } = open(many);
    choose(inputs[0], named("x.txt", "ok"), named("x.txt", "too large"));
    await answer(entry("1", "x.txt", onSubmit), entry("2", "x.txt", refused));
    expect(Array.from(inputs[0].files!, (file) => file.size)).toEqual([2]);
    await submit();
    expect(arrived()).toEqual({ 1: "ok" });
  });

  it("take all files out when they were too many", async () => {
    const { inputs, answer } = open(many);
    choose(inputs[0], "a.txt", "b.txt");
    await answer(entry("1", "a.txt", refused));
    expect(chosen(inputs[0])).toBe("");
  });

  /** Core refuses the start with one entry, for example at the limit of messages. */
  it.each(["a.txt", ""])("refuse all files with one entry, which has the name %j", async (name) => {
    const refusal = { valid: false, error: "Not now", auto_upload: false, mode: "" };
    const { handler, inputs, answer, submit, arrived, errors } = open(many);
    choose(inputs[0], "a.txt", "b.txt");
    await answer(entry("1", name, refusal));
    expect([chosen(inputs[0]), errors]).toEqual(["", ["a.txt: Not now"]]);
    handler.connectionLost(); // no file waits any more
    await submit();
    expect([arrived(), errors.length]).toEqual([{}, 1]);
    choose(inputs[0], "a.txt", "b.txt");
    await answer(entry("2", "a.txt"), entry("3", "b.txt"));
    expect(arrived()).toEqual({ 2: "a.txt", 3: "b.txt" });
  });

  it("over HTTP refuse all files with one entry", async () => {
    const entries = [entry("1", "a.txt", { valid: false, error: "Not now", auto_upload: false, mode: "" })];
    const { inputs, errors } = open(many, {
      isConnected: () => false,
      postUploadStart: async () => ({ upload_name: "doc", entries }) as any,
    });
    choose(inputs[0], "a.txt", "b.txt");
    await settle();
    expect([chosen(inputs[0]), errors]).toEqual(["", ["a.txt: Not now"]]);
  });

  it("that did not come give an error for their files only", async () => {
    const { inputs, answer, arrived, errors } = open(one + one);
    choose(inputs[0], "a.txt");
    choose(inputs[1], "b.txt");
    await answer(entry("2", "b.txt"));
    expect([arrived(), errors]).toEqual([{ 2: "b.txt" }, ["a.txt: the server did not answer"]]);
    expect(inputs.map(chosen)).toEqual(["", ""]);
  });

  it("do not come after the connection closed, so the user can choose again", async () => {
    const { handler, inputs, answer, arrived, errors } = open(one);
    choose(inputs[0], named("a.txt", "old"));
    handler.connectionLost();
    expect([chosen(inputs[0]), errors]).toEqual(["", ["a.txt: the connection closed before the upload started"]]);
    choose(inputs[0], named("a.txt", "new"));
    await answer(entry("1", "a.txt"));
    expect(arrived()).toEqual({ 1: "new" });
  });

  it("over HTTP belong to their own request", async () => {
    const requests: { resolve: (answer: any) => void; reject: (error: Error) => void }[] = [];
    const { inputs, errors } = open(one, {
      isConnected: () => false,
      postUploadStart: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
      postMultipartUpload: async () => {},
    });
    choose(inputs[0], "a.txt");
    choose(inputs[0], "b.txt");
    requests[0].reject(new Error("no network"));
    await settle();
    expect(chosen(inputs[0])).toBe("b.txt");
    requests[1].resolve({ upload_name: "doc", entries: [entry("2", "b.txt", refused)] });
    await settle();
    expect([chosen(inputs[0]), errors]).toEqual(["", ["a.txt: no network", "b.txt: refused"]]);
  });

  it("start files that no input shows, such as those of a drop zone", async () => {
    const { handler, inputs, answer, arrived } = open(one);
    await handler.startUpload("doc", [named("dropped.txt", "dropped")], inputs[0]);
    await answer(entry("1", "dropped.txt"));
    expect(arrived()).toEqual({ 1: "dropped" });
  });
});

describe("an automatic upload", () => {
  it.each([
    ["a reset", (input: HTMLInputElement) => (input.value = "")],
    ["a script that takes the input off the page", (input: HTMLInputElement) => input.remove()],
  ])("goes on when %s comes before the answer", async (_, change) => {
    const { inputs, answer, arrived, cancelled, errors } = open(one);
    choose(inputs[0], "a.txt");
    change(inputs[0]);
    await answer(entry("1", "a.txt"));
    expect([arrived(), cancelled(), errors]).toEqual([{ 1: "a.txt" }, [], []]);
  });

  it("does not go when an update emptied its input before the answer", async () => {
    const { handler, inputs, answer, arrived, cancelled } = open(one);
    choose(inputs[0], "a.txt");
    inputs[0].value = "";
    handler.inputEmptied(inputs[0]);
    const same = named("a.txt", "a.txt");
    choose(inputs[0], same);
    await answer(entry("1", "a.txt"));
    expect(inputs[0].files![0]).toBe(same);
    await answer(entry("2", "a.txt"));
    expect([arrived(), cancelled()]).toEqual([{ 2: "a.txt" }, ["1"]]);
  });

  it.each([
    ["tells the user when it was automatic", {}, ["a.txt: the page changed before the upload started"]],
    ["shows only the empty input when it waits for a submit", onSubmit, []],
  ])("stopped by an update %s", async (_name, more, wanted) => {
    const { handler, inputs, answer, arrived, cancelled, errors } = open(one);
    choose(inputs[0], "a.txt");
    inputs[0].value = "";
    handler.inputEmptied(inputs[0]);
    await answer(entry("1", "a.txt", more));
    expect([arrived(), cancelled(), errors]).toEqual([{}, ["1"], wanted]);
  });

  it("does not go when the user emptied the input before the answer", async () => {
    const { inputs, answer, arrived, cancelled, errors } = open(one);
    choose(inputs[0], "a.txt");
    choose(inputs[0]);
    await answer(entry("1", "a.txt"));
    expect([arrived(), cancelled(), errors]).toEqual([{}, ["1"], []]);
  });

  it("over HTTP does not go when the file that replaced it arrived first", async () => {
    const answers: ((answer: any) => void)[] = [];
    const uploaded: string[] = [];
    const { inputs } = open(one, {
      isConnected: () => false,
      postUploadStart: () => new Promise((resolve) => answers.push(resolve)),
      postMultipartUpload: async (data) => void uploaded.push((data.get("doc") as File).name),
    });
    choose(inputs[0], "a.txt");
    choose(inputs[0], "b.txt");
    answers[1]({ upload_name: "doc", entries: [entry("2", "b.txt")] });
    await settle();
    expect(chosen(inputs[0])).toBe("");
    answers[0]({ upload_name: "doc", entries: [entry("1", "a.txt")] });
    await settle();
    expect(uploaded).toEqual(["b.txt"]);
  });
});

describe("a file goes one time", () => {
  /** A browser can report one choice two times. */
  const again = (input: HTMLInputElement) => input.dispatchEvent(new Event("change", { bubbles: true }));

  it.each([
    ["before the answer", onSubmit, true],
    ["while it waits for the submit", onSubmit, false],
    ["before the answer to an automatic upload", {}, true],
  ])("after a second change event %s", async (_, more, isEarly) => {
    const { inputs, answer, submit, starts, arrived } = open(one);
    choose(inputs[0], "a.txt");
    if (isEarly) again(inputs[0]);
    await answer(entry("1", "a.txt", more));
    if (!isEarly) again(inputs[0]);
    await submit();
    expect([starts(), arrived()]).toEqual([[["a.txt"]], { 1: "a.txt" }]);
  });

  it.each([
    ["before the answer", true],
    ["while it waits for the submit", false],
  ])("when it stays in a new choice %s", async (_, isEarly) => {
    const { inputs, answer, submit, starts, arrived, cancelled } = open(many);
    const b = named("b.txt", "b");
    choose(inputs[0], "a.txt", b);
    if (!isEarly) await answer(entry("1", "a.txt", onSubmit), entry("2", "b.txt", onSubmit));
    choose(inputs[0], b, "c.txt");
    if (isEarly) await answer(entry("1", "a.txt", onSubmit), entry("2", "b.txt", onSubmit));
    await answer(entry("3", "c.txt", onSubmit));
    await submit();
    expect(starts()).toEqual([["a.txt", "b.txt"], ["c.txt"]]);
    expect([arrived(), cancelled()]).toEqual([{ 2: "b", 3: "c.txt" }, ["1"]]);
  });

  it("when it stays while its upload runs", async () => {
    const { inputs, answer, starts } = open(many, { postMultipartUpload: () => new Promise(() => {}) });
    const a = named("a.txt", "a");
    choose(inputs[0], a);
    await answer(entry("1", "a.txt", { mode: "proxied" }));
    choose(inputs[0], a, "b.txt");
    expect(starts()).toEqual([["a.txt"], ["b.txt"]]);
  });

  it("when the user goes back to it before the answers", async () => {
    const { inputs, answer, submit, arrived } = open(one);
    const a = named("a.txt", "a");
    choose(inputs[0], a);
    choose(inputs[0], "b.txt");
    choose(inputs[0], a);
    for (const [id, name] of [["1", "a.txt"], ["2", "b.txt"], ["3", "a.txt"]]) await answer(entry(id, name, onSubmit));
    expect(chosen(inputs[0])).toBe("a.txt");
    await submit();
    expect(arrived()).toEqual({ 3: "a" });
  });

  it("when it waited while the connection closed, because core forgot it", async () => {
    const { handler, inputs, answer, submit, arrived } = open(many);
    const a = named("a.txt", "a");
    choose(inputs[0], a);
    await answer(entry("1", "a.txt", onSubmit));
    handler.connectionLost();
    choose(inputs[0], a, "b.txt");
    expect(chosen(inputs[0])).toBe("a.txt,b.txt");
    await answer(entry("2", "a.txt", onSubmit), entry("3", "b.txt", onSubmit));
    await submit();
    expect(arrived()).toEqual({ 2: "a", 3: "b.txt" });
  });

  it("but again after an update emptied the input, for the next record", async () => {
    const uploads: (() => void)[] = [];
    const { handler, inputs, answer, starts } = open(one, {
      postMultipartUpload: () => new Promise((resolve) => uploads.push(resolve)),
    });
    const a = named("a.txt", "a");
    choose(inputs[0], a);
    await answer(entry("1", "a.txt", { mode: "proxied" }));
    inputs[0].value = "";
    handler.inputEmptied(inputs[0]);
    choose(inputs[0], a);
    expect(starts()).toEqual([["a.txt"], ["a.txt"]]);
    uploads[0]();
    await settle();
    expect(chosen(inputs[0])).toBe("a.txt");
  });
});

it("a new choice frees the place of a file whose input is gone", async () => {
  const { inputs, answer, cancelled, starts } = open(one + one);
  choose(inputs[0], "one.jpg");
  await answer(entry("1", "one.jpg", onSubmit));
  inputs[0].remove();
  choose(inputs[1], "two.jpg");
  expect([cancelled(), starts()]).toEqual([["1"], [["one.jpg"], ["two.jpg"]]]);
});

describe("a submit", () => {
  it("sends the file that the user chose last", async () => {
    const { inputs, answer, submit, arrived, cancelled } = open(one);
    choose(inputs[0], "a.txt");
    await answer(entry("1", "a.txt", onSubmit));
    choose(inputs[0], "b.txt");
    expect(cancelled()).toEqual(["1"]);
    await answer(entry("2", "b.txt", onSubmit));
    await submit();
    expect(arrived()).toEqual({ 2: "b.txt" });
  });

  it.each([
    ["the input is empty, because it is for a different record now", (input: HTMLInputElement) => (input.value = "")],
    ["the input is not on the page any more", (input: HTMLInputElement) => input.remove()],
  ])("sends nothing when %s", async (_, change) => {
    const { inputs, answer, submit, arrived, cancelled } = open(one);
    choose(inputs[0], "a.txt");
    await answer(entry("1", "a.txt", onSubmit));
    change(inputs[0]);
    await submit();
    expect([arrived(), cancelled()]).toEqual([{}, ["1"]]);
  });

  it("sends the files of its own form only", async () => {
    const { inputs, answer, submit, arrived } = open(`<form>${one}</form><form>${one}</form>`);
    choose(inputs[0], "a.txt");
    choose(inputs[1], "b.txt");
    await answer(entry("1", "a.txt", onSubmit));
    await answer(entry("2", "b.txt", onSubmit));
    await submit(inputs[1]);
    expect(arrived()).toEqual({ 2: "b.txt" });
    expect(inputs.map(chosen)).toEqual(["a.txt", ""]);
  });
});

describe("the end of an upload", () => {
  function openProxied(html: string) {
    const uploads: { resolve: () => void; reject: (error: Error) => void }[] = [];
    const page = open(html, {
      postMultipartUpload: () => new Promise((resolve, reject) => uploads.push({ resolve, reject })),
    });
    return { ...page, uploads };
  }
  const proxied = { mode: "proxied" };

  it("takes only its file out of its input", async () => {
    const { inputs, answer, uploads } = openProxied(many + one);
    choose(inputs[0], "a.txt", "b.txt");
    choose(inputs[1], "other.txt");
    await answer(entry("1", "a.txt", proxied), entry("2", "b.txt", proxied));
    uploads[0].resolve();
    await settle();
    expect(inputs.map(chosen)).toEqual(["b.txt", "other.txt"]);
  });

  it.each([
    ["arrives", ({ resolve }: { resolve: () => void }) => resolve()],
    ["fails", ({ reject }: { reject: (error: Error) => void }) => reject(new Error("no network"))],
  ])("leaves a new choice when the file before %s", async (_, end) => {
    const { inputs, answer, uploads } = openProxied(one);
    choose(inputs[0], "a.txt");
    await answer(entry("1", "a.txt", proxied));
    choose(inputs[0], "b.txt");
    end(uploads[0] as any);
    await settle();
    expect(chosen(inputs[0])).toBe("b.txt");
  });

  it("empties an input whose upload field has a quote in its name", async () => {
    const { handler, inputs, errors } = open(`<input type="file" lvt-upload='a"]b'>`);
    choose(inputs[0], "a.txt");
    await handler.handleUploadStartResponse({ upload_name: 'a"]b', entries: [entry("1", "a.txt")] } as any);
    await settle();
    expect([chosen(inputs[0]), errors]).toEqual(["", []]);
  });

  it("empties the input after a cancel", async () => {
    const { handler, inputs, answer } = open(one);
    choose(inputs[0], "a.txt");
    await answer(entry("1", "a.txt", onSubmit));
    handler.cancelUpload("1");
    expect(chosen(inputs[0])).toBe("");
  });
});
