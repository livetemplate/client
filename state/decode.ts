import type { ResponseMetadata, RuleDecision, UpdateResponse } from "../types";
import type {
  CancelUploadResponse,
  UploadProgressMessage,
  UploadStartResponse,
} from "../upload/types";
import type { PageError, Pong, Result, TopicErrorEnvelope } from "./wire";
import { expandStaticsTable } from "./statics-table";

export type UploadMessage =
  | { step: "progress"; reply: UploadProgressMessage }
  | { step: "start"; reply: UploadStartResponse }
  | { step: "cancel"; reply: CancelUploadResponse };

/** `rule` is the rule of list o that decided. Only an update of the page has a record. */
export type PageMessage = { kind: "page"; rule: RuleDecision; update: UpdateResponse };

/** An error for which the server has no page. `message` is a text for the user. */
export type ErrorMessage = { kind: "error"; code: string } & Partial<Omit<TopicErrorEnvelope & PageError, "type">>;

/**
 * The result of an action whose update comes with the answer to its request. `changes` has the
 * places in the tree that the update changes, such as "0.3". Without it, later messages must wait.
 */
export type ResultMessage = { kind: "result"; meta: ResponseMetadata } & Omit<Result, "meta">;

/** What a message of the server is. */
export type Message =
  | ({ kind: "pong" } & Omit<Pong, "pong">)
  | ResultMessage
  | ErrorMessage
  | ({ kind: "upload" } & UploadMessage)
  | PageMessage;

export const IS_PAGE: RuleDecision = {
  rule: "o5",
  at: "Page",
  applied: true,
  because: "The message is an update of the page.",
};

/**
 * Reads one message, whichever transport brought it. It throws when the text is
 * no message of the server, and changes nothing.
 */
export function decode(text: string): Message {
  const m = JSON.parse(text);
  if (!m || typeof m !== "object") throw new Error("The message is not an object");

  if (m.pong) return { kind: "pong", n: m.n, has: m.has };
  if (m.type === "error") {
    // Any code: a later version of core can send one that this client does not know.
    if (typeof m.code !== "string") throw new Error("The message is an error without a code");
    return { kind: "error", code: m.code, topic: m.topic, message: m.message, answers: m.answers };
  }
  const upload = uploadMessage(m);
  if (upload) return { kind: "upload", ...upload };
  if (!("tree" in m) && m.meta && m.answers) {
    return { kind: "result", answers: m.answers, meta: { ...m.meta, errors: m.meta.errors ?? {} }, changes: m.changes };
  }
  if (!("tree" in m)) throw new Error("The message has no page, and its kind is not known");

  m.tree ??= {}; // an older core refuses an action with the tree null
  expandStaticsTable(m.tree);
  return { kind: "page", rule: IS_PAGE, update: m };
}

function uploadMessage(m: any): UploadMessage | undefined {
  if (m.type === "upload_progress") return { step: "progress", reply: m };
  if (m.upload_name && m.entries) return { step: "start", reply: m };
  // Core before the message format 4 gives this reply no type.
  if ("success" in m && m.entry_id) return { step: "cancel", reply: m };
  return undefined;
}
