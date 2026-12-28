/** What a message goes out for: the element with the lvt-on:* attribute, and its event. */
export interface Origin {
  element: Element;
  event: string;
  /** The button that sent the form, also if a script clicked it. */
  by?: Element | null;
}

/** `send` has no place for it, because a page can replace `send`. */
const origins = new WeakMap<object, Origin>();

export function setOrigin(message: object, element: Element, event: string, by?: Element | null): void {
  origins.set(message, { element, event, by });
}

export function originOf(message: object): Origin | undefined {
  return origins.get(message);
}
