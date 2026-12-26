import { isCancelled } from "../dom/cancelled";
import { matches } from "../dom/form-methods";
import { DEFAULT_CHANGE_DEBOUNCE_MS } from "../constants";
import { staysInside } from "./drag";
import { isOwnKeyup, isRelease, type Named } from "./find";
import { attr, has, isChoice, isField, isPrivate, methodOf, opensPage } from "./forms";
import { isOfKeyboard, type Gesture } from "./gesture";

/** What occurs with an act, and the rule that said it. The rules are the list g of the tool. */
export interface Decision {
  rule: string;
  next: "nothing" | "browser" | "later" | "now";
  /** For later: so many ms. */
  wait: number;
  throttle?: number;
}

/** What the rules must know about earlier acts. */
export interface Earlier {
  isReady: boolean;
  /** The client stopped this submit itself, because it sends the form. */
  isOurs: boolean;
  /** The key that the browser made the event from. */
  gesture: Gesture;
  /** The time until the next act can go, after one with `lvt-mod:throttle`. */
  rest: number;
  isLocked(form: HTMLFormElement | null, button: Element | null): boolean;
  /** Does Enter in this field send its form now? */
  isSending(field: Element): boolean;
}

const say = (rule: string, next: Decision["next"], wait = 0): Decision => ({ rule, next, wait });

/** The first rule that fits decides. `data-confirm` asks after each rule that drops the act, and before the browser gets it. */
export function decide(e: Event, path: Element[], named: Named | undefined, earlier: Earlier): Decision {
  const { gesture, isReady, rest } = earlier;
  const isPress = e.type === "click" || e.type === "submit";
  const form = e.type === "submit" && !named?.onWindow ? (e.target as HTMLFormElement) : null;
  const submitter = form && (e as SubmitEvent).submitter;

  // Without an element, the action of the submit comes with the keyup of its Enter.
  if ((isPress && !earlier.isOurs && isCancelledByPage(e)) || (form && !named)) return say("g1", "nothing");
  if (form && gesture.forBrowser) {
    const asks = questionOfSubmit(form, submitter);
    const isAsked = asks === gesture.forBrowser.element; // at the click
    return !isAsked && isRefused(asks) ? say("g5", "nothing") : say("g6", "browser");
  }
  if (named) {
    const isFree = named.beside || isRelease(e, named.element, gesture) || isOwnKeyup(e, gesture);
    if (gesture.done && !isFree) return say("g1", "nothing");
    if (named.action === "" || staysInside(e as DragEvent, named.element)) return say("g2", "nothing");
    if (isPartOfHeldKey(e, named, gesture)) return say("g3", "nothing");
    if (isPress && (rest > 0 || earlier.isLocked(form, submitter ?? named.element))) return say("g4", "nothing");
  }
  if (isPress && isRefused(form ? questionOfSubmit(form, submitter) : questionOfClick(path, named))) return say("g5", "nothing");
  if (!named || (form && isForBrowser(form, submitter, isReady))) return say("g6", "browser");

  const { throttle, wait } = pauseOf(e, path[0], named, earlier);
  if (wait !== null) return { ...say("g7", "later", wait), throttle };
  if (throttle && rest > 0) return { ...say("g7", "later", rest), throttle };
  return { ...say("g8", "now"), throttle };
}

/** The client can have cancelled the event itself, to follow a link. */
const isCancelledByPage = (e: Event): boolean => e.defaultPrevented && isCancelled(e);

/**
 * A character in Japanese takes more than one key. A held Enter acts one time, but an arrow key
 * repeats. An element without `lvt-key` asks for no key, so it gets each event: a phone sends
 * most letters as a part of a character.
 */
function isPartOfHeldKey(e: Event, { element }: Named, gesture: Gesture): boolean {
  const { key } = gesture;
  if (e.type === "keydown" || e.type === "keyup") {
    if (!attr(element, "lvt-key") || isRelease(e, element, gesture)) return false;
    if (isOfKeyboard(e as KeyboardEvent) || key?.composing) return true;
    const { repeat, key: name } = e as KeyboardEvent;
    return e.type === "keydown" && repeat && (name === "Enter" || element instanceof HTMLFormElement);
  }
  return key?.name === "Enter" && key.repeat; // Space clicks one time, at its keyup
}

function isRefused(asks: Element | undefined | null): boolean {
  const text = asks && attr(asks, "data-confirm");
  return !!text && !window.confirm(text);
}

const questionOfSubmit = (form: HTMLFormElement, submitter: Element | null): Element =>
  submitter && has(submitter, "data-confirm") ? submitter : form;

/** The element with the action, or a link or a button with command. */
const questionOfClick = (path: Element[], named: Named | undefined): Element | undefined =>
  path.find((el) => (el === named?.element || matches(el, "a[href], button[commandfor]:enabled")) && has(el, "data-confirm"));

function isForBrowser(form: HTMLFormElement, submitter: Element | null, isReady: boolean): boolean {
  const method = methodOf(form, submitter);
  const isLeftAlone = has(form, "lvt-form:no-intercept");
  if (!isLeftAlone && !opensPage(form, submitter)) {
    // For method="dialog", the browser closes the dialog and sends nothing.
    return !isReady && method !== "dialog" && !isPrivate(form);
  }
  if (!isPrivate(form)) return true;
  // The app asked for it, and the value does not go into the address.
  if (isLeftAlone && (method === "post" || method === "dialog")) return true;
  warnPrivate(form);
  return false;
}

/**
 * Does the browser do something for this button that is no action of the server? It closes a
 * dialog, or sends a form that belongs to it.
 */
export const isWorkOfBrowser = (form: HTMLFormElement, submitter: Element): boolean =>
  methodOf(form, submitter) === "dialog" || isForBrowser(form, submitter, true);

/** The browser would send the private value, so the form stays with the client. */
export const warnPrivate = (form: Element): void =>
  console.warn("LiveTemplate: the browser does not send this form, because data-lvt-redact keeps a value of it in the browser.", form);

/** A pause in ms, or undefined. */
function msOf(el: Element, name: string): number | undefined {
  const ms = parseInt(attr(el, name) ?? "", 10);
  return ms >= 0 ? ms : undefined;
}

/** Does the act wait for a pause in the events? The event `search` never waits: the user cleared the field. */
function pauseOf(
  e: Event,
  target: Element | undefined,
  { element, change }: Named,
  earlier: Earlier
): { wait: number | null; throttle?: number } {
  if (e.type === "search") return { wait: null };
  const debounce = msOf(element, "lvt-mod:debounce");
  if (debounce !== undefined) return { wait: debounce || null };
  const throttle = msOf(element, "lvt-mod:throttle");
  if (throttle) return { wait: null, throttle };
  if (change && !isChoice(element)) return { wait: DEFAULT_CHANGE_DEBOUNCE_MS };
  // The submit comes next in the same task, and it has this text.
  const isBeforeSubmit = e.type === "change" && !!target && isField(target) && !isChoice(target) && earlier.isSending(target);
  return { wait: isBeforeSubmit ? 0 : null };
}
