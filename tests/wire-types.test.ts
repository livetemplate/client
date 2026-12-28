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
import * as decoder from "../state/decode";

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
  expect(decoder.WIRE).toBe(WIRE);
});

withCore("the saved messages of core have the types", () => {
  const saved = readdirSync(dir!)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => JSON.parse(readFileSync(join(dir!, f), "utf8")).steps)
    .map(({ message }) => message);
  expect(saved.length).toBeGreaterThan(0);
  expect(typed(saved)).toEqual([]);
}, 60_000);

it("refuses a wrong field and a wrong operation", () => {
  const wrong = [`{"tree":{},"titel":"a"}`, `{"tree":{"0":[["x","a"]]}}`, `{"tree":{"0":[["u","a"]]}}`];
  expect(typed(wrong)).toHaveLength(wrong.length);
}, 60_000);

// No saved message has these. The compiler checks them.
const fromServer: ServerMessage[] = [
  { pong: true },
  { type: "error", code: "topic_forbidden", topic: "room:1" },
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
  const kinds = fromServer.map((message) => decoder.decode(JSON.stringify(message)).kind);
  expect(kinds).toEqual(["pong", "error", "page", "page", "upload", "upload", "upload"]);
});
