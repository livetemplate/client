/** What a message goes out for: the element with the lvt-on:* attribute, and its event. */
export interface Origin {
  element: Element;
  event: string;
}

/** `send` has no place for it, because a page can replace `send`. */
const origins = new WeakMap<object, Origin>();

export function setOrigin(message: object, element: Element, event: string): void {
  origins.set(message, { element, event });
}

export function originOf(message: object): Origin | undefined {
  return origins.get(message);
}
