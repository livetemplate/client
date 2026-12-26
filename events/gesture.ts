import { elementPath } from "../dom/cancelled";
import { isChoice, sentByEnter } from "./forms";

/** One click or key of the user, with the events that the browser makes from it. It has at most one action. */
export interface Gesture {
  /** Its action went out or waits, or the user answered No. */
  done: boolean;
  key?: Key;
}

/** A key that went down. The browser makes clicks and submits from Enter and Space. */
interface Key {
  name: string;
  target: Element | null;
  /** The user holds it. */
  repeat: boolean;
  /** It is a part of a character, for example in Japanese. */
  composing: boolean;
}

/** Two keys can be down at the same time. While the user composes, the name can differ between down and up. */
const idOf = ({ code, key }: KeyboardEvent): string => code || key;

/** Did the browser make this click from the key? A script can also click, and its click is not from the browser. */
export function isClickOfKey(click: Pick<MouseEvent, "isTrusted" | "detail" | "target">, key: Key): boolean {
  return click.isTrusted && click.detail === 0 && clicks(key, click.target);
}

function clicks(key: Key, button: EventTarget | null): boolean {
  if (!key.target || (key.name !== "Enter" && key.name !== " ")) return false;
  return isInside(key.target, button) || isClickOfEnter(button, key);
}

/** Enter in a field clicks the first submit button of its form. The focus is not on this button. */
export function isClickOfEnter(button: EventTarget | null, key: Key | undefined): boolean {
  if (key?.name !== "Enter" || !key.target || isInside(key.target, button)) return false;
  return !!button && sentByEnter(key.target)?.button === button;
}

/** Without a button, Enter in a field sends the form itself. */
function sendsWithoutClick({ name, target }: Key, form: EventTarget | null): boolean {
  const sent = name === "Enter" && target && sentByEnter(target);
  return !!sent && !sent.button && sent.form === form;
}

const isInside = (el: Element, other: EventTarget | null): boolean =>
  other instanceof Element && Node.prototype.contains.call(other, el);

/** Finds which events belong together, by what they are about. The time does not say it: a script can click too. */
export class Gestures {
  /** The keys that are down. */
  private readonly down = new Map<string, Gesture & { key: Key }>();
  /** The last one of them, until the browser made its click or submit. */
  private byKey?: Gesture & { key: Key };
  /** The last click, until its task ends. */
  private click?: { gesture: Gesture; path: Element[] };

  /** The browser sends the submit of an Enter in a later task than its keydown, so the key counts until keyup. */
  watch(signal: AbortSignal): void {
    const on = (type: string, listener: (e: Event) => void) =>
      window.addEventListener(type, listener, { capture: true, signal });
    on("keydown", (e) => this.keyGoesDown(e as KeyboardEvent));
    on("keyup", (e) => this.keyGoesUp(e as KeyboardEvent));
    on("pointerdown", () => (this.byKey = undefined));
    on("blur", (e) => {
      if (e.target !== window) return;
      this.byKey = undefined;
      this.down.clear(); // the keyup goes to a different window
    });
  }

  of(e: Event, path: Element[]): Gesture {
    switch (e.type) {
      case "keydown":
      case "keyup":
        return this.down.get(idOf(e as KeyboardEvent)) ?? { done: false };
      case "click":
        return this.ofClick(e as MouseEvent, path);
      case "submit":
        return this.ofSubmit(e as SubmitEvent);
      case "input":
      case "change": // of a checkbox or a radio button. That of a select comes later than its click
        if (path[0] instanceof HTMLInputElement && isChoice(path[0]) && this.click?.path[0] === path[0]) return this.click.gesture;
    }
    return { done: false };
  }

  /** The browser makes nothing from a click that is cancelled. */
  clickIsCancelled(): void {
    this.click = undefined;
  }

  /** Does Enter in this field send its form now? The browser first sends `change`, if the text is new. */
  isSending(field: Element): boolean {
    const key = this.byKey?.key;
    return key?.name === "Enter" && key.target === field && sentByEnter(field) !== null;
  }

  private keyGoesDown(e: KeyboardEvent): void {
    // Safari can end the composition before the key, and then only 229 is left of it.
    const composing = e.isComposing || e.keyCode === 229;
    this.byKey = { done: false, key: { name: e.key, target: elementPath(e)[0] ?? null, repeat: e.repeat, composing } };
    this.down.set(idOf(e), this.byKey);
  }

  private keyGoesUp(e: KeyboardEvent): void {
    const id = idOf(e);
    const key = this.down.get(id);
    if (!key) return;
    if (e.key === " ") this.byKey = key; // Space clicks after its keyup
    setTimeout(() => {
      if (this.down.get(id) === key) this.down.delete(id);
      if (this.byKey === key) this.byKey = undefined;
    });
  }

  private ofClick(e: MouseEvent, path: Element[]): Gesture {
    const isOfLabel = this.click?.path.some(
      (el) => el instanceof HTMLLabelElement && el.control === e.target && this.click!.path[0] !== e.target
    );
    const isOfKey = this.byKey && isClickOfKey(e, this.byKey.key);
    const gesture = isOfLabel ? this.click!.gesture : isOfKey ? this.byKey! : { done: false };
    if (isOfKey) this.byKey = undefined;
    const click = (this.click = { gesture, path });
    setTimeout(() => this.click === click && (this.click = undefined));
    return gesture;
  }

  /** The browser makes one submit from a click or a key. The next one comes from a script. */
  private ofSubmit({ submitter, target }: SubmitEvent): Gesture {
    const { byKey, click } = this;
    if (submitter && click?.path.includes(submitter)) {
      this.click = undefined;
      return click.gesture;
    }
    // An element around the form can stop the click, so that only the submit comes.
    if (!byKey || !(submitter ? clicks(byKey.key, submitter) : sendsWithoutClick(byKey.key, target))) return { done: false };
    this.byKey = undefined;
    return byKey;
  }
}
