/** Browser-facing handler contracts. Import these only in DOM-enabled projects. */

export interface ClientOnlyElementContext {
  /** Current attribute value, read when the handler accesses it. */
  readonly value: string;
  /** Page-lifetime signal for listeners and observers created by the handler. */
  readonly signal: AbortSignal;
}

export interface ClientOnlyElementHandler {
  attribute: string;
  onElementAdded(element: Element, context: ClientOnlyElementContext): void;
}

export interface ClientOnlyPageContext {
  root: Document;
  wrapperRoot: Document;
  scanRoot: Document;
  signal: AbortSignal;
}

export interface ClientOnlyPageHandler {
  attribute: string;
  /** Runs once at bundle evaluation when the attribute is present in the document. */
  setup(context: ClientOnlyPageContext): void;
}
