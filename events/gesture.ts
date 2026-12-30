import { elementPath } from "../dom/cancelled";
import { matches } from "../dom/form-methods";
import { actionNamesMatch } from "../utils/action-name";

/** An action that one event of an act has. */
export interface Candidate {
  /** The type of the event. */
  type: string;
  element: Element;
  action: string;
}

interface Waiting extends Candidate {
  run(): void;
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

const holds = (el: Element, other: Element): boolean => Node.prototype.contains.call(el, other);
const contains = (el: Element, other: Element): boolean => el !== other && holds(el, other);

/**
 * One click or key of the user, with the events that the browser makes from it. An action that a
 * later event can beat waits here. If no such event comes, it goes: the page can stop an event, or
 * a field is not valid.
 */
export class Gesture {
  /** The last click, key or submit that had its action, or that a rule dropped. */
  won?: Candidate;
  /** The user already answered the question of the submit. */
  isAsked = false;
  /** An element that listens to the window got the key when it went down, so it also gets the `keyup`. */
  isOfWindow = false;
  /** The submit of an Enter whose `keyup` can still have an action. */
  submit?: Waiting & { data: Record<string, unknown> };
  private waiting: Waiting[] = [];
  private isDropped = false;

  constructor(public key?: Key) {}

  wait(action: Waiting): void {
    this.waiting.push(action);
  }

  /** This action goes, so those that it beats do not. Returns them. */
  beat(action: Candidate): Candidate[] {
    const lost = this.waiting.filter((other) => beats(action, other));
    this.waiting = this.waiting.filter((other) => !lost.includes(other));
    return lost;
  }

  /** Did another event of this act win against this one? */
  isOver(action: Candidate, submitter?: Element | null): boolean {
    const { won, waiting } = this;
    if (this.isDropped) return true;
    const isNearer = (other: Candidate) => !beats(action, other) && !contains(other.element, action.element);
    switch (action.type) {
      case "submit":
        // The button has an action of its own, or the field names the key.
        return [won, ...waiting].some((other) => other && other.type !== "submit" && !beats(action, other) &&
          (other.type !== "click" || (!!submitter && holds(submitter, other.element))));
      case "click":
        return !!this.key && (!!won || waiting.some(isNearer));
      case "keyup":
        return !!won && won.type !== "keydown" && (contains(action.element, won.element) || actionNamesMatch(won.action, action.action));
    }
    return false;
  }

  /** Nothing that can beat them comes any more. */
  settle(isKeyUp = false): void {
    const all = this.waiting;
    this.waiting = [];
    if (isKeyUp && this.submit) all.push(this.submit);
    if (isKeyUp) this.submit = undefined;
    all.forEach(({ run }) => !this.isDropped && run());
  }

  /** The user said No, so nothing more comes from this act. */
  drop(): void {
    this.isDropped = true;
    this.waiting = [];
  }
}

const isOfForm = (el: Element, form: Element): boolean => holds(form, el) || (el as HTMLInputElement).form === form;

/** The nearest one wins. If a click or a key has the action of its submit, the submit wins, because it has the fields. A key and its keyup do not compete. */
const beats = ({ type, element, action }: Candidate, other: Candidate): boolean =>
  !type.startsWith("key") &&
  (contains(other.element, element) || (type === "submit" && isOfForm(other.element, element) && actionNamesMatch(other.action, action)));

/** Two keys can be down at the same time. While the user composes, the name can differ between down and up. */
const idOf = ({ code, key }: KeyboardEvent): string => code || key;

/**
 * Did the keyboard take this key for a character? `isComposing` does not say it: on Android, each
 * word is a composition while the user types it, and the Enter after it is a real one. The
 * browser also sends the form for such an Enter.
 */
export const isOfKeyboard = (e: KeyboardEvent): boolean => e.keyCode === 229;

/** Enter in a field clicks the first submit button of its form. The focus is not on this button. */
export const isClickOfEnter = (button: Element, { key }: Gesture): boolean =>
  key?.name === "Enter" && !!key.target && !Node.prototype.contains.call(button, key.target);

/** The user pressed a key on the submit button itself, so the form is as near as the button. */
export function pressedButton(e: Event, { key }: Gesture): Element | null {
  const submitter = e.type === "submit" ? (e as SubmitEvent).submitter : null;
  return submitter && key?.target && holds(submitter, key.target) ? submitter : null;
}

const NO_FIELD = new Set(["submit", "button", "reset", "image"]);

interface Click {
  event: Event;
  path: readonly Element[];
  gesture: Gesture;
  /** The click on a label from which the browser made this one. */
  ofLabel?: Click;
  /** The page did not stop it on its way, so its elements had their chance. */
  isAsked?: boolean;
}

/** Finds which events belong together, by what they are about. The time does not say it: a script can click too. */
export class Gestures {
  /** The keys that are down. */
  private readonly down = new Map<string, Gesture>();
  /** The key from which the browser makes its events now. */
  private byKey?: Gesture;
  private lastKey?: Gesture;
  /** The clicks of this task. */
  private clicks: Click[] = [];

  /** The window hears an event before a listener of the page can stop it. */
  watch(signal?: AbortSignal): void {
    const on = (type: string, listener: (e: Event) => void) =>
      window.addEventListener(type, listener, { capture: true, signal });
    on("keydown", (e) => this.keyGoesDown(e as KeyboardEvent));
    // The browser makes the click or the submit of Enter in this task, for the element that has the focus now.
    on("keypress", (e) => {
      if (this.lastKey?.key?.name === "Enter") this.follow(this.lastKey, elementPath(e)[0]);
    });
    on("keyup", (e) => {
      const id = idOf(e as KeyboardEvent);
      const gesture = this.down.get(id);
      if (!gesture) return;
      // The browser clicks for Space after its keyup.
      if (gesture.key!.name === " ") this.byKey = gesture;
      setTimeout(() => {
        if (this.down.get(id) === gesture) this.down.delete(id);
        if (this.byKey === gesture) this.byKey = undefined;
        gesture.settle(true);
      });
    });
    on("click", (e) => this.begin(e));
    on("pointerdown", () => this.settle());
    on("blur", (e) => {
      if (e.target !== window) return;
      const all = Array.from(this.down.values());
      this.down.clear(); // the keyup can go to a different window
      all.forEach((gesture) => gesture.settle(true));
    });
  }

  of(e: Event): Gesture {
    const { target } = e;
    switch (e.type) {
      case "keydown":
      case "keyup":
        return this.down.get(idOf(e as KeyboardEvent)) ?? new Gesture();
      case "click":
        return this.clickOf(e).gesture;
      case "submit": {
        const { submitter } = e as SubmitEvent;
        const click = submitter && this.lastClick(({ path }) => path.includes(submitter));
        // Without a button, the browser sends a form only for Enter in a field. All others come from a script.
        const from = this.byKey?.key?.name === "Enter" ? this.byKey.key.target : null;
        const key = !submitter && from instanceof HTMLInputElement && !NO_FIELD.has(from.type) && from.form === target;
        return (click ? click.gesture : key && this.byKey) || new Gesture();
      }
      case "input":
      case "change": // of a checkbox or a radio button
        return this.lastClick(({ path }) => path[0] === target)?.gesture ?? new Gesture();
    }
    return new Gesture();
  }

  /** The elements that already had their chance in this act. */
  askedBy(e: Event): readonly Element[] {
    const click = this.clickOf(e);
    click.isAsked = true;
    return click.ofLabel?.isAsked ? click.ofLabel.path : [];
  }

  private clickOf = (e: Event): Click => this.clicks.find(({ event }) => event === e) ?? this.begin(e);

  private lastClick = (fits: (click: Click) => boolean): Click | undefined => this.clicks.filter(fits).pop();

  private begin(event: Event): Click {
    const path = elementPath(event);
    const ofLabel = this.lastClick(
      (click) => click.path[0] !== path[0] && click.path.some((el) => el instanceof HTMLLabelElement && el.control === path[0])
    );
    // A script can click too, and its click is not from the browser.
    const byKey = event.isTrusted && (event as MouseEvent).detail === 0 ? this.byKey ?? this.keyOfLink(path[0]) : undefined;
    const click: Click = { event, path, gesture: ofLabel?.gesture ?? byKey ?? new Gesture(), ofLabel };
    this.clicks.push(click);
    setTimeout(() => {
      this.clicks = this.clicks.filter((other) => other !== click);
      click.gesture.settle();
    });
    return click;
  }

  /** Chrome clicks on a link already in the `keydown` of Enter, before the `keypress`. */
  private keyOfLink(target: Element): Gesture | undefined {
    const gesture = this.lastKey;
    const isDown = !!gesture && [...this.down.values()].includes(gesture);
    return isDown && gesture.key!.name === "Enter" && gesture.key!.target === target && matches(target, "a[href]") ? gesture : undefined;
  }

  private follow(gesture: Gesture, target: Element | undefined): void {
    gesture.key!.target = target ?? null;
    this.byKey = gesture;
    setTimeout(() => {
      if (this.byKey === gesture) this.byKey = undefined;
      gesture.settle();
    });
  }

  /** The next act of the user can come before the timer of the last one. */
  settle(): void {
    const { byKey, clicks } = this;
    this.byKey = undefined;
    this.clicks = [];
    byKey?.settle();
    // The page stopped an Enter, so no keypress came.
    this.down.forEach((gesture) => gesture.key?.name === "Enter" && gesture.settle());
    clicks.forEach(({ gesture }) => gesture.settle());
  }

  /** A held key is one act, with one or more events. */
  private keyGoesDown(e: KeyboardEvent): void {
    this.settle();
    const id = idOf(e);
    const key = { name: e.key, target: elementPath(e)[0] ?? null, repeat: e.repeat, composing: isOfKeyboard(e) };
    const before = this.down.get(id);
    if (!e.repeat) before?.settle(true); // its keyup did not come
    const gesture = (e.repeat && before) || new Gesture(key);
    gesture.key = key;
    this.down.set(id, gesture);
    this.lastKey = gesture;
  }
}
