import type { ChangedTags } from "./dom/page-tags";

export interface TreeNode {
  [key: string]: any;
  s?: string[];
}

/**
 * What one rule of the client decided. The rules are in inspect/stages.json of
 * core, under their ids: list y for a list of the page, and list z for the page.
 */
export interface RuleDecision {
  rule: string;
  /** "Page", or the path of a slot from the top, such as 2 or 1.0 */
  at: string;
  applied: boolean;
  because: string;
}

export interface UpdateRules {
  /** False after an error. The page is then wrong until it gets the full tree. */
  ok: boolean;
  /** The stage that failed, and the text of the error. */
  failed?: { stage: "merge" | "render" | "patch"; because: string };
  y: RuleDecision[];
  z: RuleDecision[];
}

export interface ResponseMetadata {
  success: boolean;
  errors: { [key: string]: string };
  action?: string;
  /** The action is the name of a button in a <form method="dialog">, and no method has it. */
  noMethod?: boolean;
  capabilities?: string[];
  /** Every lvt-* attribute name the template uses, authored spelling (initial render only). */
  attributes?: string[];
}

export interface UpdateResponse {
  tree: TreeNode;
  meta?: ResponseMetadata;
  /** The page's new title text, sent only when a dynamic <title> changed. */
  title?: string;
  /**
   * The attributes of <html> and <body> that changed, for a tag with an action in it.
   * With a full tree, all attributes of such a tag.
   */
  tags?: ChangedTags;
  /** The number of the message format, in each message with a full tree. */
  wire?: number;
  /**
   * The number of the update. It is there only when core records updates, and
   * the client then sends back what it did (state/update-record.ts).
   */
  number?: number;
  /**
   * The number of the action that caused the update: in its reply, which has `meta`,
   * and in its later results, which have none. Core repeats what the client gave the
   * action. A push has no number. An event of Stream has the number of the action that
   * started the stream.
   */
  answers?: number;
  /** Fields and elements that show the value of the server again (ctx.ResetField): names and ids. */
  reset?: string[];
  /**
   * The fields whose value the app read in the action. Only the answer to an action has it
   * that went out with `auto`. An older core does not send it.
   */
  read?: string[];
  /** Only the state of the uploads changed, so each file input is for the same record as before. */
  uploads?: boolean;
  /**
   * Only in an answer over HTTP: core made an answer with a higher number after this one.
   * Its data can still be older, see OpenActions.answer. An older core sends none.
   */
  order?: number;
  /** The name and the id of the page, only in the first message. See PageToken. */
  page?: string;
  /** The number of the place of a first message on its socket, see SocketSequence. */
  place?: number;
}

import type { Logger, LogLevel } from "./utils/logger";

export interface LiveTemplateClientOptions {
  wsUrl?: string;
  liveUrl?: string;
  autoReconnect?: boolean;
  reconnectDelay?: number;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onError?: (error: Event) => void;
  logLevel?: LogLevel;
  debug?: boolean;
  logger?: Logger;
  /**
   * Whether the client may change document.title and the attributes of <html> and
   * <body>: from an update, and after a link navigation. Default true. Set it
   * to false for a client that renders an app embedded in a page it does not own,
   * so the host page keeps its own.
   */
  updateDocumentTitle?: boolean;
}
