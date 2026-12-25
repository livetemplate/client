export interface TreeNode {
  [key: string]: any;
  s?: string[];
}

export interface UpdateResult {
  html: string;
  changed: boolean;
  dom?: Element;
  targetedOps?: TargetedRangeOp[];
  /** One decision for each list that the update changes: can only its rows change? */
  lists?: RuleDecision[];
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
  y: RuleDecision[];
  z: RuleDecision[];
}

/**
 * Describes a single keyed-range diff op that can be applied directly to
 * the live DOM, bypassing full HTML reconstruction. Produced by
 * `TreeRenderer.applyUpdate` when the range is targeted-eligible (data-key
 * present, no nested ranges, container resolvable).
 */
export interface TargetedRangeOp {
  rangePath: string;
  ops: any[];
  statics: string[];
  idKey?: string;
  /** The range as it is after the ops. */
  range?: any;
}

export interface ResponseMetadata {
  success: boolean;
  errors: { [key: string]: string };
  action?: string;
  capabilities?: string[];
  /** Every lvt-* attribute name the template uses, authored spelling (initial render only). */
  attributes?: string[];
}

export interface UpdateResponse {
  tree: TreeNode;
  meta?: ResponseMetadata;
  /** The page's new title text, sent only when a dynamic <title> changed. */
  title?: string;
  /** The number of the message format, in each message with a full tree. */
  wire?: number;
  /**
   * The number of the update. It is there only when core records updates, and
   * the client then sends back what it did (state/update-record.ts).
   */
  number?: number;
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
