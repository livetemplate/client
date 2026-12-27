import { buttonAction } from "../dom/cancelled";
import { matches } from "../dom/form-methods";
import { isRedacted, redactedKeys } from "../dom/redact";
import { actionNamesMatch } from "../utils/action-name";
import { attr, has, isChoice, isField, isOfBrowser, opensPage, sentByEnter, sentForm, submitName } from "./forms";
import { isClickOfEnter, type Gesture } from "./gesture";
import { isCombo, isTyping, keyFits } from "./keys";

/** An element that names an action for the event. */
export interface Named {
  element: Element;
  /** It is empty for a drag event that has work only in the browser. */
  action: string;
  /** It only listens, so its action goes beside the one of the gesture: a key without `lvt-key`, or the window. */
  beside?: boolean;
  onWindow?: boolean;
  /** The field saves itself with Change(). */
  change?: boolean;
  /** Only if no click and no submit of this key comes. Browsers differ, and the page can stop the click. */
  unlessFollowed?: boolean;
}

/** The rule that ended the search, and what it found. Only a key can have more than one. */
export interface Found {
  rule: string;
  names: Named[];
}

/** The event with which a field saves itself through Change(), or null if it does not. */
export type Saves = (field: Element) => "input" | "change" | null;

const none = (rule: string): Found => ({ rule, names: [] });
const one = (rule: string, element: Element, action: string): Found => ({ rule, names: [{ element, action }] });

/**
 * Asks each element from the target up to the root. An empty `lvt-on:` ends the search. The rules
 * are the list e of the tool.
 */
export function find(e: Event, path: Element[], gesture: Gesture, saves: Saves, isUnchanged = false): Found {
  switch (e.type) {
    case "click":
      return isClickOfEnter(e.target, gesture.key) ? none("e1") : findForClick(e, path, saves, isUnchanged);
    case "submit":
      return findForSubmit(e as SubmitEvent, path, gesture);
    case "keydown":
    case "keyup":
      return findForKey(e as KeyboardEvent, path, gesture, saves);
  }
  const names: Named[] = [];
  const [field] = path;
  const saveEvent = saves(field);
  const named = nearest(path, e.type);
  const isFound = !!named && (named.action !== "" || /^(drag|drop)/.test(e.type));
  // An element around a field that saves itself only listens.
  if (isFound) names.push(saveEvent && !gesture.done ? { ...named, beside: true } : named);
  if (saveEvent === e.type) names.push({ element: field, action: "change", change: true });
  return { rule: isFound ? "e2" : "e8", names };
}

/** The first element that has an `lvt-on:` for the event. Its action can be empty. */
export function nearest(path: Element[], type: string): Named | undefined {
  const element = path.find((el) => has(el, `lvt-on:${type}`));
  return element && { element, action: attr(element, `lvt-on:${type}`)! };
}

/** The elements that listen to the window, in the sequence of the page. */
export function findForWindow(e: Event, elements: Element[], gesture: Gesture): Named[] {
  const isKey = e.type === "keydown" || e.type === "keyup";
  return elements.flatMap((element) => {
    const action = attr(element, `lvt-on:window:${e.type}`);
    const fits =
      !isKey ||
      isRelease(e, element, gesture) ||
      (!isSkipped(element) && keyFits(e as KeyboardEvent, attr(element, "lvt-key")));
    return action && fits ? [{ element, action, beside: true, onWindow: true }] : [];
  });
}

/** `isUnchanged`: the user clicked on a radio button that was on already, so no change comes. */
function findForClick(e: Event, path: Element[], saves: Saves, isUnchanged = false): Found {
  for (const [i, el] of path.entries()) {
    const form = sentForm(el);
    const own = attr(el, "lvt-on:click");
    if (own && !(form && submitHas(own, form, el))) return one("e2", el, own);
    const name = buttonAction(el, e);
    if (name) return one("e3", el, name);
    if (form) return none("e5");
    if (el instanceof HTMLLabelElement && clicksField(el, path.slice(0, i))) return none("e6");
    if (!isUnchanged && isChoice(el) && !el.disabled && sendsChange(path.slice(i), saves)) return none("e7");
    if (own === "") break;
  }
  return none("e8");
}

function findForSubmit(e: SubmitEvent, path: Element[], { key, done }: Gesture): Found {
  const form = e.target as HTMLFormElement;
  // The app gave the action to the keyup of this Enter, which comes next.
  if (key?.target && path[0] === form && !done) {
    const later = namesKeyup(key.target, form);
    if (later && !submitHas(later, form, e.submitter)) return none("e2");
  }
  return findForm(e);
}

export function findForm({ submitter, target }: SubmitEvent): Found {
  const form = target as HTMLFormElement;
  return one(attr(form, "lvt-on:submit") ? "e2" : "e4", form, submitName(form, submitter) ?? "submit");
}

/** The action of an element from the field up to its form that names Enter in `lvt-key` for keyup. */
function namesKeyup(field: Element, form: HTMLFormElement): string | null {
  for (let el: Element | null = field; el; el = el === form ? null : el.parentElement) {
    if (attr(el, "lvt-key") === "Enter" && attr(el, "lvt-on:keyup")) return attr(el, "lvt-on:keyup");
  }
  return null;
}

/**
 * Does this keyup end a keydown whose action ran at the same element? Then its action goes too,
 * also if the focus moved or a modifier went up first. A push-to-talk button must switch off again.
 */
export const isRelease = (e: Event, element: Element, { pressed }: Gesture): boolean =>
  e.type === "keyup" && !!pressed?.has(element);

/** Is this the keyup of a key whose keydown had the action of the act? It is an act of its own, for the nearest element that names it. */
export const isOwnKeyup = (e: Event, { pressed }: Gesture): boolean =>
  e.type === "keyup" && !!pressed && Array.from(pressed.values()).includes(true);

function findForKey(e: KeyboardEvent, path: Element[], gesture: Gesture, saves: Saves): Found {
  const names: Named[] = [];
  for (const [i, element] of path.entries()) {
    const action = attr(element, `lvt-on:${e.type}`);
    if (action === null) continue;
    const filter = attr(element, "lvt-key");
    const ends = isRelease(e, element, gesture);
    if (!action) {
      if (ends || keyFits(e, filter)) break;
    } else if (!filter) {
      // Of the elements that listen to all keys, the nearest one gets it. One around it can still name the key.
      if (!names.length) names.push({ element, action, beside: true });
    } else if (ends || keyFits(e, filter)) {
      // The browser clicks for Enter at its keydown, and for Space after its keyup.
      const clicksLater = e.type === "keydown" || (e.key === " " && !isOwnKeyup(e, gesture));
      const isNext = !ends && clicksLater && !isCombo(filter) && hasNextAction(e, path, i, action, saves);
      if (isNext !== true) names.push({ element, action, ...(isNext === "possibly" && { unlessFollowed: true }) });
      break;
    }
  }
  return { rule: names.length ? "e2" : "e8", names };
}

const BUTTONS = "button, summary, input[type=submit], input[type=image], input[type=button], input[type=reset]";
/** What the browser clicks for a key. */
const CLICKED_BY: Record<string, string> = {
  Enter: `a[href], ${BUTTONS}`,
  " ": `${BUTTONS}, input[type=checkbox], input[type=radio]`,
};

/**
 * Does the browser make a click or a submit from this key with an action that is nearer to the
 * target than path[i], or that is the same one?
 */
function hasNextAction(e: KeyboardEvent, path: Element[], i: number, action: string, saves: Saves): boolean | "possibly" {
  if (e.defaultPrevented) return false; // the page took the key
  const [target] = path;
  const below = path.slice(0, i);
  const sent = e.key === "Enter" && sentByEnter(target);
  if (sent && below.includes(sent.form)) return sent.isSure || "possibly";
  if (sent) return sent.isSure && submitHas(action, sent.form, sent.button);
  const clicked = CLICKED_BY[e.key];
  const isNearer = i > 0 && !!clicked && matches(target, clicked) && findForClick(e, below, saves).rule !== "e8";
  return isNearer && "possibly";
}

/** Only a shortcut on the window has this. */
const isSkipped = (element: Element): boolean => has(element, "lvt-mod:skip-when-typing") && isTyping();

/** Does the submit of this form send this action? */
function submitHas(action: string, form: HTMLFormElement, submitter: Element | null): boolean {
  if (has(form, "lvt-form:no-intercept") || opensPage(form, submitter)) return false;
  return actionNamesMatch(action, submitName(form, submitter) ?? "submit");
}

/** In a label, a click on these does not go to its field. */
const INTERACTIVE = "a[href], button, input, select, textarea, details, audio[controls], video[controls]";

function clicksField({ control }: HTMLLabelElement, below: Element[]): boolean {
  return !!control && !matches(control, ":disabled") && !below.some((el) => matches(el, INTERACTIVE));
}

/** Does something from the field up to the root send its choice? */
function sendsChange(path: Element[], saves: Saves): boolean {
  return saves(path[0]) !== null || !!nearest(path, "change")?.action || !!nearest(path, "input")?.action;
}

const HAS_NO_TEXT = new Set(["hidden", "submit", "button", "reset", "image", "file", "password"]);
/** Parts of `autocomplete`. Some pages show a password as text. */
const SECRET = /(^|\s)(cc-\S*|one-time-code|(current|new)-password)(\s|$)/i;

/** For a controller with Change(). */
export const changeEvent: Saves = (field) => {
  if (!isField(field) || !field.name || HAS_NO_TEXT.has(field.type)) return null;
  if (attr(field, "lvt-on:input") || attr(field, "lvt-on:change")) return null;
  if (SECRET.test(attr(field, "autocomplete") ?? "")) return null;
  if (field.form && isOfBrowser(field.form)) return null;
  if (isRedacted(field)) return null;
  // If a private field has the same name, the server gets no text.
  if (redactedKeys(field.ownerDocument).has(field.name)) return null;
  return isChoice(field) ? "change" : "input";
};
