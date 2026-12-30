/**
 * The types of the messages. Core makes them from its Go types and saves them in
 * testdata/wire.ts, and state/wire.ts is a copy.
 *
 *   LIVETEMPLATE_FIXTURES_DIR=<core>/testdata/wire npx jest wire-types
 *
 * Without the folder the tests of the saved files skip. With
 * LIVETEMPLATE_FIXTURES_REQUIRED=1 they fail.
 */
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import * as ts from "typescript";
import { WIRE } from "../state/wire";
import type { BrowserMessage, ServerMessage } from "../state/wire";
import { decode } from "../state/decode";
import { locationIn } from "../transport/page-token";

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR;
const required = process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1";
const withCore = required || (dir && existsSync(join(dir, "..", "wire.ts"))) ? it : it.skip;

/** The errors of the compiler for one file beside state/wire.ts. */
function errorsIn(source: string): string[] {
  const file = join(__dirname, "../state/wire-messages.ts");
  const options: ts.CompilerOptions = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2020, types: [] };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => name === file || fileExists(name);
  host.getSourceFile = (name, version) =>
    name === file ? ts.createSourceFile(name, source, version) : getSourceFile(name, version);
  return ts
    .getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
}

const typed = (messages: string[]) =>
  errorsIn(`import type { ServerMessage } from "./wire";\n` +
    `export const messages: ServerMessage[] = [\n${messages.join(",\n")}\n];`);

withCore("state/wire.ts is the file of core", () => {
  expect(readFileSync(join(__dirname, "../state/wire.ts"), "utf8")).toBe(
    readFileSync(join(dir!, "..", "wire.ts"), "utf8")
  );
});

const read = (...path: string[]) => JSON.parse(readFileSync(join(dir!, ...path), "utf8"));

withCore("the saved messages of core have the types", () => {
  const updates = readdirSync(dir!)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => read(f).steps);
  const others = read("..", "messages.json");
  expect(updates.length).toBeGreaterThan(0);
  expect(others.length).toBeGreaterThan(0);
  expect(typed([...updates, ...others].map(({ message }) => message))).toEqual([]);
}, 60_000);

/** What the client reads in a message. The redirect is no message of a page, so a different function reads it. */
const readKind = (text: string) => (locationIn(text, "https://app.example/") ? "redirect" : decode(text).kind);

withCore("the client reads the saved messages of core", () => {
  const kinds = read("..", "messages.json").map(({ name, message }: Record<string, string>) => `${readKind(message)}: ${name}`);
  expect(kinds).toEqual([
    "error: a topic that the user cannot have",
    "pong: a pong",
    "pong: a pong for an action that did not arrive",
    "page: an update over HTTP",
    "result: the place of this update",
    "pong: a pong for an action that arrived",
    "result: the place of an update for which all must wait",
    "redirect: a redirect over HTTP",
    "upload: a refused upload",
    "upload: the start of an upload to a storage",
    "upload: the start of an upload",
    "upload: the progress of an upload",
    "upload: a cancelled upload",
    "error: a later result that the template cannot show",
    "page: an action whose result the template cannot show",
  ]);
});

it("refuses a wrong field and a wrong operation", () => {
  const wrong = [`{"tree":{},"titel":"a"}`, `{"tree":{"0":[["x","a"]]}}`, `{"tree":{"0":[["u","a"]]}}`];
  expect(typed(wrong)).toHaveLength(wrong.length);
}, 60_000);

// The compiler checks these. So a new name in core fails here too, after state/wire.ts is new.
const fromServer: ServerMessage[] = [
  { pong: true },
  { pong: true, n: 7, has: false },
  { type: "error", code: "topic_forbidden", topic: "room/1" },
  { type: "error", code: "render", message: "Please try again.", answers: 7 },
  { answers: 7, meta: { success: true, errors: null, action: "save" }, changes: ["0.3"] },
  { location: "/next", done: true },
  { tree: {}, meta: { success: false, errors: { name: "is required" }, action: "save" }, answers: 7, reset: ["name"] },
  { tree: {}, title: "Inbox (2)", tags: { html: { class: "dark", lang: null } }, number: 3 },
  {
    upload_name: "photos",
    chunk_size: 65536,
    entries: [
      { entry_id: "e1", client_name: "a.png", valid: true, error: "", auto_upload: true, mode: "volume" },
      {
        entry_id: "e2",
        client_name: "b.png",
        valid: true,
        error: "",
        auto_upload: false,
        mode: "direct",
        external: { uploader: "s3", url: "https://files.example/b", fields: null, headers: { "Content-Type": "image/png" } },
      },
      { entry_id: "e3", client_name: "c.exe", valid: false, error: "is not an image", auto_upload: false, mode: "" },
    ],
  },
  {
    type: "upload_progress",
    upload_name: "photos",
    entry_id: "e1",
    client_name: "a.png",
    progress: 50,
    bytes_recv: 100,
    bytes_total: 200,
  },
  { type: "upload_cancelled", entry_id: "e1", success: true },
];
export const fromBrowser: BrowserMessage[] = [
  { action: "save", submitter: "save", data: { name: "Ann", done: true }, n: 7 },
  { action: "__ping__", data: { wire: WIRE } },
  { action: "__full__", data: {} },
  { action: "__navigate__", data: { page: "2" }, n: 8 },
  { action: "upload_start", upload_name: "photos", files: [{ name: "a.png", type: "image/png", size: 200 }] },
  { action: "upload_chunk", entry_id: "e1", chunk_base64: "QQ==", offset: 0, total: 200 },
  { action: "upload_complete", upload_name: "photos", entry_ids: ["e1"], n: 9 },
  { action: "upload_complete", upload_name: "photos", entries: [{ client_name: "b.png", size: 3, ref: "https://files.example/b" }] },
  { action: "cancel_upload", entry_id: "e1" },
];

it("the client reads each message of the server", () => {
  const kinds = fromServer.map((message) => readKind(JSON.stringify(message)));
  expect(kinds).toEqual(["pong", "pong", "error", "error", "result", "redirect", "page", "page", "upload", "upload", "upload"]);
});
