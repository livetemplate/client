/** What goes out for one thing that the user did. */
export interface Act {
  /** Counts up in the sequence of `send`, over all roots of the page. */
  id: number;
  action: string;
  data: Record<string, unknown>;
  /** The type of the browser event, such as "click" or "input". */
  event: string;
  /** The element that names the action, or the form. */
  element: Element;
  /** The field whose value is in the data. */
  field?: Element;
  /** The button that sent the form. */
  submitter?: HTMLButtonElement;
  /** The form or the button has method="dialog", so the browser never sends the form. */
  dialog?: boolean;
  /** The user did not ask for it: an `input` event or `Change()`. */
  automatic: boolean;
}

/**
 * True: the act waits, and `end` must follow, also if the act is lost. False: the browser does
 * what it does without the client. Nothing: the act is done, or `send` dropped it.
 */
export type Send = (act: Act) => boolean | void;

export interface Page {
  send: Send;
  /** Ends all listeners. */
  signal?: AbortSignal;
  /** False only while the first connection starts. */
  ready?(): boolean;
  /** Does the controller have a method Change()? */
  hasChange?(): boolean;
  /** The tool shows which rule decided: `e` how the client found the action, and `g` what occurs with it. */
  decided?(rule: string, e: Event, element?: Element): void;
  /**
   * After `run` of an update, for a field that the user changed: did the update bring a value that
   * this page never sent? Then the field can belong to a different record. No for the answer to a
   * save that had this field: the server cleaned up the text. Nothing if the client does not know it.
   */
  isOther?(field: Element): boolean | undefined;
  /** True when a save starts to wait, and false when none waits any more. */
  holding?(on: boolean): void;
}
