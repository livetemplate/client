import { elementPath } from "../dom/cancelled";
import { isChoice, sentByEnter } from "./forms";

/** One click or key of the user, with the events that the browser makes from it. It has at most one action. */
export interface Gesture {
  /** Its action went out or waits, or the user answered No. */
  done: boolean;
  key?: Key;
  /**
   * The elements whose action for `keydown` ran, and if it was the one of the act. The keyup is then
   * an act of its own, for example for push-to-talk.
   */
  pressed?: Map<Element, boolean>;
  /** The click was on a submit button with an action of its own. The submit is then only for the browser. */
  forBrowser?: ForBrowser;
  /** Runs if no click and no submit of the key comes, or no change from the click on a radio button. */
  ifNothingFollows?(): void;
  /** Sends the form that waited for the keyup of its Enter, if the keyup had no action. */
  ifNoKeyup?(): void;
}

export interface ForBrowser {
  /** The element with the action. */
  element: Element;
  /** Runs the action. Without it, the action went out before, or the throttle dropped the click. */
  run?(): void;
}

/** A key that went down. The browser makes clicks and submits from Enter and Space. */
interface Key {
  name: string;
  /** The browser clicks here for Enter. An action for `keydown` can move the focus first. */
  target: Element | null;
  /** The user holds it. */
  repeat: boolean;
  /** The keyboard took it for a character, for example in Japanese. */
  composing: boolean;
}

/** Two keys can be down at the same time. While the user composes, the name can differ between down and up. */
const idOf = ({ code, key }: KeyboardEvent): string => code || key;

/**
 * Did the keyboard take this key for a character? `isComposing` does not say it: on Android, each
 * word is a composition while the user types it, and the Enter after it is a real one. The
 * browser also sends the form for such an Enter.
 */
export const isOfKeyboard = (e: KeyboardEvent): boolean => e.keyCode === 229;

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

/** The browser made all events from the click, or from the press of the key. */
function nothingFollows(gesture: Gesture): void {
  const run = gesture.ifNothingFollows;
  gesture.ifNothingFollows = undefined;
  if (!gesture.done) run?.();
}

function keyIsUp(gesture: Gesture): void {
  nothingFollows(gesture);
  const run = gesture.ifNoKeyup;
  gesture.ifNoKeyup = undefined;
  if (!gesture.done) run?.();
}

/** Finds which events belong together, by what they are about. The time does not say it: a script can click too. */
export class Gestures {
  /** The keys that are down. */
  private readonly down = new Map<string, Gesture & { key: Key }>();
  /** The last one of them, until the browser made its click or submit. */
  private byKey?: Gesture & { key: Key };
  /** The page cancelled the submit. It can check something, and then send the form with this button itself. */
  private readonly cancelled = new WeakMap<Element, ForBrowser>();
  /** The last click, until its task ends. */
  private click?: { gesture: Gesture; path: Element[] };

  /** The browser sends the submit of an Enter in a later task than its keydown, so the key counts until keyup. */
  watch(signal: AbortSignal): void {
    const on = (type: string, listener: (e: Event) => void) =>
      window.addEventListener(type, listener, { capture: true, signal });
    on("keydown", (e) => this.keyGoesDown(e as KeyboardEvent));
    // It goes to the element that has the focus after keydown, and the browser clicks for Enter after it.
    on("keypress", (e) => {
      const { byKey } = this;
      if (!byKey) return;
      byKey.key.target = elementPath(e)[0] ?? null;
      // The click or the submit of Enter comes in the same task. Space clicks after its keyup.
      if (byKey.ifNothingFollows && byKey.key.name === "Enter") setTimeout(() => nothingFollows(byKey));
    });
    on("keyup", (e) => this.keyGoesUp(e as KeyboardEvent));
    on("pointerdown", () => (this.byKey = undefined));
    on("blur", (e) => {
      if (e.target !== window) return;
      this.byKey = undefined;
      // The keyup can go to a different window. If it comes here, it still ends its keydown.
      for (const [id, gesture] of this.down) {
        const { key, pressed } = gesture;
        this.down.set(id, { done: false, key: { ...key, composing: false }, pressed });
        keyIsUp(gesture);
      }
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
        if (this.byKey?.key.target === path[0]) this.byKey.ifNothingFollows = undefined;
        if (path[0] instanceof HTMLInputElement && isChoice(path[0]) && this.click?.path[0] === path[0]) {
          this.click.gesture.ifNothingFollows = undefined;
          return this.click.gesture;
        }
    }
    return { done: false };
  }

  /** The browser makes nothing from a click that is cancelled. */
  clickIsCancelled(): void {
    this.click = undefined;
  }

  /** The user can click on a radio button that is on already. The browser makes a change in the same task, or none. */
  ifNoChange(gesture: Gesture, run: () => void): void {
    gesture.ifNothingFollows = run;
    setTimeout(() => nothingFollows(gesture));
  }

  submitIsCancelled({ submitter }: SubmitEvent, forBrowser: ForBrowser): void {
    if (submitter) this.cancelled.set(submitter, forBrowser);
  }

  /** Does Enter in this field send its form now? The browser first sends `change`, if the text is new. */
  isSending(field: Element): boolean {
    const key = this.byKey?.key;
    return key?.name === "Enter" && key.target === field && sentByEnter(field) !== null;
  }

  private keyGoesDown(e: KeyboardEvent): void {
    const key = { name: e.key, target: elementPath(e)[0] ?? null, repeat: e.repeat, composing: isOfKeyboard(e) };
    const { pressed, ifNoKeyup }: Partial<Gesture> = (e.repeat && this.down.get(idOf(e))) || {};
    this.byKey = { done: false, key, pressed, ifNoKeyup };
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
      keyIsUp(key);
    });
  }

  private ofClick(e: MouseEvent, path: Element[]): Gesture {
    const isOfLabel = this.click?.path.some(
      (el) => el instanceof HTMLLabelElement && el.control === e.target && this.click!.path[0] !== e.target
    );
    const isOfKey = this.byKey && isClickOfKey(e, this.byKey.key);
    const gesture = isOfLabel ? this.click!.gesture : isOfKey ? this.byKey! : { done: false };
    if (isOfKey) this.byKey = gesture.ifNothingFollows = undefined;
    const click = (this.click = { gesture, path });
    setTimeout(() => this.click === click && (this.click = undefined));
    return gesture;
  }

  /** The browser makes one submit from a click or a key. The next one comes from a script. */
  private ofSubmit({ submitter, target }: SubmitEvent): Gesture {
    const { byKey, click } = this;
    const forBrowser = submitter ? this.cancelled.get(submitter) : undefined;
    if (submitter) this.cancelled.delete(submitter);
    if (submitter && click?.path.includes(submitter)) {
      this.click = undefined;
      return click.gesture;
    }
    // An element around the form can stop the click, so that only the submit comes.
    if (byKey && (submitter ? clicks(byKey.key, submitter) : sendsWithoutClick(byKey.key, target))) {
      this.byKey = undefined;
      byKey.ifNothingFollows = undefined;
      return byKey;
    }
    return { done: !!forBrowser, forBrowser };
  }
}
