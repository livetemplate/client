/**
 * A user in jsdom. It sends the events that Chrome sends for a click, a key and typed text, in the
 * same sequence. They are trusted, as those of a browser: jsdom itself has only events of a script.
 */

const implOf = (wrapper: any): any =>
  wrapper[Object.getOwnPropertySymbols(wrapper).find((symbol) => symbol.description === "impl")!];

/** Sends an event as the browser does it. */
export function fire<E extends Event>(target: EventTarget, event: E): E {
  implOf(event).isTrusted = true;
  implOf(target)._dispatch(implOf(event));
  return event;
}

/** The task of the browser ends, and timers of 0 ms run before the next thing that the user does. */
const endTask = () => void jest.advanceTimersByTime(0);

const bubbles = { bubbles: true, cancelable: true, composed: true };
/** The fields whose text is new since their last `change`. */
const dirty = new Map<Element, string>();

function commit(field: Element | null): void {
  const text = field && dirty.get(field);
  if (field && dirty.delete(field) && (field as HTMLInputElement).value === text) fire(field, new Event("change", { bubbles: true }));
}

/** The user types this text. */
export function type(el: Element, text: string): void {
  if (document.activeElement !== el) leave();
  (el as HTMLElement).focus();
  (el as HTMLInputElement).value = text;
  dirty.set(el, text);
  fire(el, new Event("input", { bubbles: true }));
}

/** The focus goes away, and the browser first sends `change` for new text. */
export function leave(): void {
  commit(document.activeElement);
  (document.activeElement as HTMLElement | null)?.blur();
  endTask();
}

export function click(el: Element, more: MouseEventInit = {}): Event {
  fire(el, new MouseEvent("pointerdown", bubbles));
  if (!fire(el, new MouseEvent("mousedown", bubbles)).defaultPrevented) {
    if (document.activeElement !== el) leave();
    (el as HTMLElement).focus?.();
  }
  const event = fire(el, new MouseEvent("click", { ...bubbles, detail: 1, ...more }));
  endTask();
  return event;
}

/** Chooses in a select. Chrome sends the click first. */
export function choose(select: HTMLSelectElement, ...values: string[]): void {
  click(select);
  for (const option of Array.from(select.options)) option.selected = values.includes(option.value);
  fire(select, new Event("input", { bubbles: true }));
  fire(select, new Event("change", { bubbles: true }));
  endTask();
}

const BUTTONS = "a[href], button, summary, input[type=submit]";
const TEXTS = `input:not([type]), input[type=text], input[type=search], input[type=number], input[type=password]`;

/** One event of a key, for keys that overlap. */
export const key = (el: Element, type: "keydown" | "keyup", init: KeyboardEventInit): Event =>
  fire(el, new KeyboardEvent(type, { ...bubbles, code: init.key, ...init }));

/** The keyboard takes the key for a character, as for Japanese. The browser then does nothing with it. */
export const composing = { isComposing: true, keyCode: 229 };

/** A key goes down, `times` times if the user holds it, and up again. An action can move the focus while it is down. */
export function press(el: Element, key: string, more: KeyboardEventInit & { times?: number } = {}): void {
  const { times = 1, ...init } = more;
  if (document.activeElement !== el) {
    leave();
    (el as HTMLElement).focus?.();
  }
  for (let i = 0; i < times; i++) {
    const down = fire(focused(el), new KeyboardEvent("keydown", { ...bubbles, code: key, ...init, key, repeat: i > 0 }));
    if (key !== "Enter" || down.defaultPrevented || init.keyCode === 229) continue;
    const next = focused(el);
    if (!fire(next, new KeyboardEvent("keypress", { ...bubbles, code: key, ...init, key })).defaultPrevented) enter(next);
    endTask();
  }
  fire(focused(el), new KeyboardEvent("keyup", { ...bubbles, code: key, ...init, key, isComposing: false, keyCode: 0 }));
  if (key === " " && el.matches(`${BUTTONS}, input[type=checkbox], input[type=radio]`)) clickByKey(el);
  endTask();
}

/** A key goes to the element with the focus, or to this one if it cannot have the focus. */
const focused = (el: Element): Element => {
  const now = document.activeElement;
  return now && now !== document.body ? now : el;
};

const clickByKey = (el: Element) => fire(el, new MouseEvent("click", { ...bubbles, detail: 0 }));

function enter(el: Element): void {
  if (el.matches(BUTTONS)) {
    clickByKey(el);
    return;
  }
  const { form } = el as HTMLInputElement;
  if (!form || !(el instanceof HTMLInputElement)) return;
  commit(el);
  const buttons = document.querySelectorAll<HTMLButtonElement>("button:not([type]), button[type=submit], input[type=submit], input[type=image]");
  const button = Array.from(buttons).find((el) => el.form === form);
  if (button) clickByKey(button);
  else if (form.querySelectorAll(TEXTS).length === 1) form.requestSubmit();
}
