/** What goes out for one thing that the user did. */
export interface Act {
  /** Counts up in the sequence of `send`, over all roots of the page. */
  id: number;
  action: string;
  data: Record<string, unknown>;
  /** The `data-key` of its row, from the time of the event. An update can show a different record in the same row before `send`. */
  key: string | null;
  /** The type of the browser event, such as "click" or "input". */
  event: string;
  /** The element that names the action, or the form. */
  element: Element;
  /** The field whose value is in the data. */
  field?: Element;
  /** The button that sent the form. */
  submitter?: Submitter;
  /** The user did not ask for it: an `input` event or `Change()`. */
  automatic: boolean;
}

export type Submitter = HTMLButtonElement | HTMLInputElement;

/**
 * True: the act waits, and `end` must follow, also if the act is lost. False: the browser does
 * what it does without the client, so it posts a form. After a pause it posts the form only if
 * the values are the same. Nothing: the act is done, or `send` dropped it.
 */
export type Send = (act: Act) => boolean | void;

export interface Page {
  send: Send;
  /** Ends all listeners. The saves that wait then do not go out. */
  signal?: AbortSignal;
  /** False only while the first connection starts. */
  ready?(): boolean;
  /** Does the controller have a method Change()? */
  hasChange?(): boolean;
  /** For the tool: each rule that decided, with the element that names an action. */
  decided?(rule: string, e: Event, element?: Element): void;
  /** True when a save starts to wait, and false when none waits any more. */
  holding?(on: boolean): void;
}
